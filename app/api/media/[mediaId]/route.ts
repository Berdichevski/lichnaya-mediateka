import { NextResponse } from 'next/server';
import { ensureSchema, getEnv, readMedia } from '@/lib/server';
import { getCurrentUser } from '@/app/own-auth';
import { boundedVideoRange } from '@/lib/video-ranges';
import { validUploadId } from '@/lib/uploads';
import { allowedDeeplexVideoUrl } from '@/lib/deeplex-import';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { qualityDimensions } from '@/lib/video-quality';
import { canManageTitle } from '@/lib/admin-access';

export const runtime = 'edge';

export async function GET(request: Request, context: { params: Promise<{ mediaId: string }> }) {
  if (!await getCurrentUser()) return new NextResponse('Unauthorized', { status: 401 });
  try {
    const { mediaId } = await context.params;
    let row = await readMedia(mediaId);
    if (!row) return new NextResponse('Not found', { status: 404 });
    const runtime = getEnv();
    const url = new URL(request.url);
    const qualityId = url.searchParams.get('quality');
    if (qualityId && qualityId !== 'original') {
      if (!validUploadId(qualityId)) return new NextResponse('Quality not found', { status: 404 });
      row = await runtime.DB.prepare('SELECT * FROM media_variants WHERE id = ? AND media_id = ?').bind(qualityId, mediaId).first<Record<string, unknown>>();
      if (!row) return new NextResponse('Quality not found', { status: 404 });
    }
    if (row.stream_manifest && (!qualityId || qualityId === 'original')) return new Response(null, { status: 307, headers: { Location: `/api/hls/${encodeURIComponent(mediaId)}/master.m3u8`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
    if (row.external_url) {
      const externalUrl = allowedDeeplexVideoUrl(row.external_url);
      return new Response(null, { status: 307, headers: {
        Location: externalUrl,
        'Cache-Control': 'private, no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      } });
    }
    const size = Number(row.size_bytes);
    const range = boundedVideoRange(request.headers.get('range'), size, request.method === 'GET' && url.searchParams.get('stream') === '1');
    if (range === 'invalid') return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' } });
    const object = request.method === 'HEAD' ? await runtime.FILES.head(String(row.file_key)) : await runtime.FILES.get(String(row.file_key), range ? { range: { offset: range.start, length: range.end - range.start + 1 } } : undefined);
    if (!object) return new NextResponse('Not found', { status: 404 });
    const headers = new Headers({
      'Content-Type': String(row.content_type || 'video/mp4'),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=3600, no-transform',
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
      'ETag': object.httpEtag,
    });
    if (range) {
      headers.set('Content-Length', String(range.end - range.start + 1));
      headers.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    } else {
      headers.set('Content-Length', String(size));
    }
    return new Response(request.method === 'HEAD' ? null : (object as R2ObjectBody).body, { status: range ? 206 : 200, headers });
  } catch (error) {
    console.error('media stream failed', error);
    return new NextResponse('Media unavailable', { status: 503 });
  }
}

export async function HEAD(request: Request, context: { params: Promise<{ mediaId: string }> }) {
  return GET(request, context);
}

export async function PATCH(request: Request, context: { params: Promise<{ mediaId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  try {
    const { mediaId } = await context.params;
    if (!validUploadId(mediaId)) throw new RequestError('Некорректное видео.', 400);
    const dimensions = qualityDimensions(await readJsonBody(request));
    const { DB } = await ensureSchema();
    const media = await DB.prepare('SELECT m.source_width, m.source_height, t.owner_id FROM media m JOIN titles t ON t.id = m.title_id WHERE m.id = ? AND t.deleting_at IS NULL').bind(mediaId).first<{ source_width: number | null; source_height: number | null; owner_id: string | null }>();
    if (!media) throw new RequestError('Видео не найдено.', 404);
    if (!canManageTitle(user, media.owner_id)) throw new RequestError('Нет доступа к редактированию релиза.', 403);
    if (media.source_width != null && media.source_height != null && (media.source_width !== dimensions.width || media.source_height !== dimensions.height)) throw new RequestError('Разрешение оригинала уже определено другим исходным файлом.', 409);
    await DB.prepare('UPDATE media SET source_width = ?, source_height = ? WHERE id = ? AND source_width IS NULL AND source_height IS NULL').bind(dimensions.width, dimensions.height, mediaId).run();
    return NextResponse.json({ ok: true, sourceWidth: dimensions.width, sourceHeight: dimensions.height });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('source dimensions failed', error);
    return NextResponse.json({ error: 'Не удалось сохранить разрешение оригинала.' }, { status: 500 });
  }
}
