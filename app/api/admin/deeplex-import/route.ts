import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { fetchDeeplexOverviewMetadata, mergeDeeplexMetadata, parseDeeplexImportItem } from '@/lib/deeplex-import';
import { fetchPoster } from '@/lib/poster-files';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { sanitizeFileName, ensureSchema } from '@/lib/server';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

function posterExtension(contentType: string) {
  if (contentType === 'image/png') return 'png';
  if (contentType === 'image/webp') return 'webp';
  return 'jpg';
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user?.isAdmin) return NextResponse.json({ error: 'Импорт доступен только администратору.' }, { status: 404 });

  try {
    const body = await readJsonBody(request);
    const parsed = parseDeeplexImportItem(body.item);
    const remote = await fetchDeeplexOverviewMetadata(parsed.overviewUrl).catch(() => ({}));
    const item = mergeDeeplexMetadata(parsed, remote);
    const { DB, FILES } = await ensureSchema();
    const existing = await DB.prepare('SELECT id, poster_key FROM titles WHERE source_url = ? AND deleting_at IS NULL ORDER BY created_at ASC LIMIT 1')
      .bind(item.overviewUrl).first<{ id: string; poster_key: string | null }>();
    const titleId = existing?.id ?? crypto.randomUUID();
    const currentMedia = existing ? (item.kind === 'series'
      ? await DB.prepare('SELECT id FROM media WHERE title_id = ? AND season_number = ? AND episode_number = ? ORDER BY created_at ASC LIMIT 1')
        .bind(titleId, item.seasonNumber, item.episodeNumber).first<{ id: string }>()
      : await DB.prepare('SELECT id FROM media WHERE title_id = ? ORDER BY created_at ASC LIMIT 1').bind(titleId).first<{ id: string }>()) : null;
    const mediaId = currentMedia?.id ?? crypto.randomUUID();
    const now = Date.now();
    let posterKey = existing?.poster_key ?? null;
    let storedPosterKey: string | null = null;
    let posterWarning: string | null = null;

    if (item.posterUrl) {
      try {
        const poster = await fetchPoster(item.posterUrl);
        posterKey = `posters/${titleId}/deeplex.${posterExtension(poster.contentType)}`;
        await FILES.put(posterKey, poster.bytes, { httpMetadata: { contentType: poster.contentType } });
        storedPosterKey = posterKey;
      } catch { posterWarning = 'Обложка не загрузилась; запись импортирована без неё.'; }
    }

    try {
      const statements = existing ? [
        DB.prepare(`UPDATE titles SET name = ?, kind = ?, description = COALESCE(?, description), year = COALESCE(?, year), genre = COALESCE(?, genre),
          rating = COALESCE(?, rating), poster_key = COALESCE(?, poster_key), owner_id = ?, updated_at = ? WHERE id = ? AND deleting_at IS NULL`)
          .bind(item.title, item.kind, item.description, item.year, item.genre, item.rating, posterKey, user.userId, now, titleId),
      ] : [
        DB.prepare(`INSERT INTO titles (id, name, kind, description, year, genre, rating, source_url, poster_key, owner_id, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(titleId, item.title, item.kind, item.description, item.year, item.genre, item.rating, item.overviewUrl, posterKey, user.userId, now, now),
      ];
      const mediaFileName = item.kind === 'series'
        ? `${sanitizeFileName(item.title)}-S${item.seasonNumber}E${item.episodeNumber}.mp4`
        : `${sanitizeFileName(item.title)}.mp4`;
      statements.push(currentMedia
        ? DB.prepare("UPDATE media SET season_number = ?, episode_number = ?, episode_title = ?, external_url = ?, file_name = ?, content_type = 'video/mp4', size_bytes = 0 WHERE id = ? AND title_id = ?")
          .bind(item.seasonNumber, item.episodeNumber, item.episodeTitle, item.directUrl, mediaFileName, mediaId, titleId)
        : DB.prepare(`INSERT INTO media (id, title_id, season_number, episode_number, episode_title, file_key, external_url, file_name, content_type, size_bytes, created_at)
          VALUES (?, ?, ?, ?, ?, '', ?, ?, 'video/mp4', 0, ?)`)
          .bind(mediaId, titleId, item.seasonNumber, item.episodeNumber, item.episodeTitle, item.directUrl, mediaFileName, now));
      statements.push(DB.prepare('INSERT INTO activity_events (user_id, kind, title_id, title_name, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(user.userId, existing ? 'edit' : 'ready', titleId, item.title, now));
      await DB.batch(statements);
    } catch (error) {
      if (storedPosterKey) await FILES.delete(storedPosterKey).catch(() => undefined);
      throw error;
    }

    return NextResponse.json({
      ok: true,
      action: existing ? 'updated' : 'created',
      titleId,
      metadata: { description: Boolean(item.description), year: Boolean(item.year), genre: Boolean(item.genre), rating: Boolean(item.rating), poster: Boolean(posterKey) },
      warning: posterWarning,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Deeplex import failed', error);
    return NextResponse.json({ error: error instanceof RequestError ? error.message : 'Не удалось импортировать запись Deeplex.' }, { status: error instanceof RequestError ? error.status : 503 });
  }
}
