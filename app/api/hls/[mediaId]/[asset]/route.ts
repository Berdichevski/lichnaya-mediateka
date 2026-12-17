import { after, NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { getEnv, readMedia, readQualities, readQuality } from '@/lib/server';
import { hlsAdaptiveMasterPlaylist, packageAsset, parseStreamPackage, rewritePackagePlaylist, type HlsRendition } from '@/lib/media-package';
import { boundedVideoRange } from '@/lib/video-ranges';
import { validUploadId } from '@/lib/uploads';
import { privateMediaHeaders, readCachedFragment, storeCachedFragment } from '@/lib/fragment-cache';

export const runtime = 'edge';
type Context = { params: Promise<{ mediaId: string; asset: string }> };

const contentTypes: Record<string, string> = {
  m3u8: 'application/vnd.apple.mpegurl; charset=utf-8',
  mp4: 'video/mp4',
  m4a: 'audio/mp4',
  vtt: 'text/vtt; charset=utf-8',
};

export async function GET(request: Request, context: Context) {
  if (!await getCurrentUser()) return new NextResponse('Unauthorized', { status: 401 });
  try {
    const { mediaId, asset: requested } = await context.params;
    if (!validUploadId(mediaId)) return new NextResponse('Not found', { status: 404 });
    const media = await readMedia(mediaId);
    if (!media || media.external_url) return new NextResponse('Not found', { status: 404 });
    const selectedQuality = new URL(request.url).searchParams.get('quality');
    if (selectedQuality && !validUploadId(selectedQuality)) return new NextResponse('Not found', { status: 404 });
    if (requested === 'master.m3u8') {
      const renditions: HlsRendition[] = [];
      if (media.stream_manifest) renditions.push({ id: null, manifest: parseStreamPackage(JSON.parse(String(media.stream_manifest)), Number(media.size_bytes)) });
      const qualities = await readQualities(mediaId);
      for (const quality of qualities.filter(item => item.adaptive)) {
        const row = await readQuality(mediaId, quality.id);
        if (!row?.stream_manifest) continue;
        try { renditions.push({ id: quality.id, manifest: parseStreamPackage(JSON.parse(String(row.stream_manifest)), Number(row.size_bytes)), width: quality.width, height: quality.height }); } catch { /* Ignore one corrupt optional rendition. */ }
      }
      const audio = renditions.find(item => item.id === null) ?? renditions[0];
      if (!audio) return new NextResponse('Not found', { status: 404 });
      const body = hlsAdaptiveMasterPlaylist(mediaId, renditions, audio, selectedQuality || undefined);
      return new Response(body, { headers: { 'Content-Type': contentTypes.m3u8, ...privateMediaHeaders, 'X-Content-Type-Options': 'nosniff' } });
    }
    const row = selectedQuality ? await readQuality(mediaId, selectedQuality) : media;
    if (!row?.stream_manifest) return new NextResponse('Not found', { status: 404 });
    const totalSize = Number(row.size_bytes);
    const manifest = parseStreamPackage(JSON.parse(String(row.stream_manifest)), totalSize);
    const asset = packageAsset(manifest, requested);
    if (!asset) return new NextResponse('Not found', { status: 404 });
    const runtime = getEnv();
    const extension = requested.slice(requested.lastIndexOf('.') + 1);
    if (extension === 'm3u8') {
      const expectedMedia = requested === manifest.video.playlist ? manifest.video.media : manifest.audioTracks.find((track) => track.playlist === requested)?.media;
      if (!expectedMedia) return new NextResponse('Not found', { status: 404 });
      const object = await runtime.FILES.get(String(row.file_key), { range: { offset: asset.offset, length: asset.size } });
      if (!object) return new NextResponse('Not found', { status: 404 });
      const body = rewritePackagePlaylist(await object.text(), mediaId, expectedMedia, selectedQuality);
      return new Response(request.method === 'HEAD' ? null : body, { headers: { 'Content-Type': contentTypes.m3u8, 'Content-Length': String(new TextEncoder().encode(body).byteLength), ...privateMediaHeaders, 'X-Content-Type-Options': 'nosniff' } });
    }
    const isSubtitle = extension === 'vtt';
    const range = isSubtitle ? null : boundedVideoRange(request.headers.get('range'), asset.size, true, 32 * 1024 ** 2);
    if (range === 'invalid') return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${asset.size}`, 'Accept-Ranges': 'bytes' } });
    const relative = range ?? { start: 0, end: asset.size - 1 };
    const length = relative.end - relative.start + 1;
    const cache = typeof caches === 'undefined' ? undefined : (caches as CacheStorage & { default?: Cache }).default;
    const cached = request.method === 'HEAD' || isSubtitle
      ? { key: null, response: undefined }
      : await readCachedFragment(cache, new URL(request.url).origin, String(row.file_key), asset.offset + relative.start, length);
    const partial = Boolean(range);
    const headers = new Headers({
      'Content-Type': contentTypes[extension] ?? 'application/octet-stream',
      'Content-Length': String(length), ...privateMediaHeaders,
      'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff',
    });
    if (!isSubtitle) headers.set('Accept-Ranges', 'bytes');
    if (partial) headers.set('Content-Range', `bytes ${relative.start}-${relative.end}/${asset.size}`);
    if (cached.response) return new Response(cached.response.body, { status: partial ? 206 : 200, headers });
    const object = request.method === 'HEAD'
      ? await runtime.FILES.head(String(row.file_key))
      : await runtime.FILES.get(String(row.file_key), { range: { offset: asset.offset + relative.start, length: relative.end - relative.start + 1 } });
    if (!object) return new NextResponse('Not found', { status: 404 });
    const response = new Response(request.method === 'HEAD' ? null : (object as R2ObjectBody).body, { status: partial ? 206 : 200, headers });
    if (cache && cached.key && request.method !== 'HEAD') {
      const copy = response.clone();
      after(() => storeCachedFragment(cache, cached.key!, copy, length));
    }
    return response;
  } catch (error) {
    console.error('HLS package stream failed', error);
    return new NextResponse('Media unavailable', { status: 503 });
  }
}

export async function HEAD(request: Request, context: Context) {
  return GET(request, context);
}
