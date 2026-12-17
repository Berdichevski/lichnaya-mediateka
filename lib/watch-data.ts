import type { AppUser } from '@/app/own-auth';
import { readMedia, readNextEpisode, readQualities, readQualityPackages, readSubtitles } from '@/lib/server';
import type { WatchPayload } from '@/lib/watch-types';
import { parseStreamPackage } from '@/lib/media-package';

export async function readWatchPayload(mediaId: string, user: Pick<AppUser, 'userId' | 'isAdmin'>): Promise<WatchPayload> {
  const row = await readMedia(mediaId).catch(() => null);
  const [storedSubtitles, storedQualities, nextRow] = row ? await Promise.all([
    readSubtitles(mediaId).catch(() => []),
    readQualities(mediaId).catch(() => []),
    String(row.title_kind) === 'series' ? readNextEpisode(mediaId).catch(() => null) : Promise.resolve(null),
  ]) : [[], [], null];
  let streamPackage = null;
  let packageQualityId: string | null = null;
  if (row?.stream_manifest) {
    try { streamPackage = parseStreamPackage(JSON.parse(String(row.stream_manifest)), Number(row.size_bytes)); }
    catch { /* A malformed manifest must not expose arbitrary package ranges. */ }
  }
  if (!streamPackage) {
    const rows = await readQualityPackages(mediaId).catch(() => []);
    for (const item of rows) try {
      streamPackage = parseStreamPackage(JSON.parse(String(item.stream_manifest)), Number(item.size_bytes));
      packageQualityId = String(item.id); break;
    } catch { /* Try the next optional rendition. */ }
  }
  const subtitles = [
    ...storedSubtitles.map((item, index) => ({ ...item, url: `/api/subtitles/${encodeURIComponent(item.id)}`, isDefault: index === 0 && !streamPackage?.subtitles.some((track) => track.isDefault) })),
    ...(streamPackage?.subtitles.map((item) => ({ id: item.id, label: item.label, language: item.language, url: `/api/hls/${encodeURIComponent(mediaId)}/${item.asset}${packageQualityId ? `?quality=${encodeURIComponent(packageQualityId)}` : ''}`, isDefault: item.isDefault })) ?? []),
  ];
  const audioTracks = streamPackage?.audioTracks.map(({ id, label, language, isDefault }) => ({ id, label, language, isDefault })) ?? [];
  const qualities = storedQualities;
  const media = row ? {
    id: mediaId,
    titleId: String(row.title_id),
    canEdit: user.isAdmin || row.owner_id === user.userId,
    posterUrl: row.poster_key ? `/api/posters/${row.title_id}?v=${row.title_updated_at}` : null,
    titleName: String(row.title_name),
    titleKind: String(row.title_kind) as 'film' | 'series',
    episodeTitle: row.episode_title ? String(row.episode_title) : null,
    seasonNumber: row.season_number == null ? null : Number(row.season_number),
    episodeNumber: row.episode_number == null ? null : Number(row.episode_number),
    contentType: String(row.content_type || 'video/mp4'),
  } : null;
  const nextEpisode = nextRow ? {
    id: String(nextRow.id),
    seasonNumber: nextRow.season_number == null ? null : Number(nextRow.season_number),
    episodeNumber: nextRow.episode_number == null ? null : Number(nextRow.episode_number),
    episodeTitle: nextRow.episode_title ? String(nextRow.episode_title) : null,
  } : null;
  return { mediaId, media, nextEpisode, subtitles, audioTracks, qualities, adaptive: Boolean(streamPackage), originalAdaptive: Boolean(row?.stream_manifest) };
}
