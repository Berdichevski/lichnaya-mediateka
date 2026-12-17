import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { ensureSchema, readCatalog, srtToVtt } from '@/lib/server';
import { readLimitedForm, RequestError } from '@/lib/request-security';
import { assertEpisodeSlotsAvailable, episodeSubtitles, parseEpisodeAdditions } from '@/lib/episode-additions';
import { validUploadId, type UploadRow } from '@/lib/uploads';
import { canManageTitle } from '@/lib/admin-access';

export const runtime = 'edge';
type ExistingEpisode = { id: string; seasonNumber: number | null; episodeNumber: number | null; episodeTitle: string | null };

export async function POST(request: Request, context: { params: Promise<{ titleId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  // A separate claim per submission keeps concurrent additions isolated.
  const claimId = crypto.randomUUID();
  const newKeys: string[] = [];
  let claimed = false;
  let committed = false;
  try {
    const { titleId } = await context.params;
    if (!validUploadId(titleId)) throw new RequestError('Сериал не найден.', 404);
    const { DB, FILES } = await ensureSchema();
    const title = await DB.prepare('SELECT owner_id, kind, updated_at FROM titles WHERE id = ? AND deleting_at IS NULL').bind(titleId).first<{ owner_id: string | null; kind: string; updated_at: number }>();
    if (!title) throw new RequestError('Сериал не найден.', 404);
    if (!canManageTitle(user, title.owner_id)) throw new RequestError('Нет доступа к редактированию сериала.', 403);
    if (title.kind !== 'series') throw new RequestError('Новые серии можно добавлять только к сериалу.', 400);
    const form = await readLimitedForm(request);
    const additions = parseEpisodeAdditions(form.get('episodes'));
    const ids = additions.map((episode) => episode.uploadId);
    const subtitles = episodeSubtitles(form, ids);
    const existing = (await DB.prepare('SELECT id, season_number AS seasonNumber, episode_number AS episodeNumber, episode_title AS episodeTitle FROM media WHERE title_id = ? ORDER BY season_number, episode_number').bind(titleId).all<ExistingEpisode>()).results;
    // Retrying the same files after a lost response must not duplicate episodes.
    if (additions.every((episode) => existing.some((item) => item.id === episode.uploadId && item.seasonNumber === episode.seasonNumber && item.episodeNumber === episode.episodeNumber && item.episodeTitle === episode.episodeTitle))) {
      const used = await DB.prepare("SELECT COUNT(*) AS count FROM uploads WHERE user_id = ? AND state = 'used' AND id IN (SELECT value FROM json_each(?))").bind(user.userId, JSON.stringify(ids)).first<{ count: number }>();
      if (used?.count === ids.length) return NextResponse.json({ ok: true, title: (await readCatalog(titleId, user.userId))[0], alreadyAdded: true });
    }
    const version = Number(form.get('updatedAt'));
    if (!Number.isSafeInteger(version) || version !== title.updated_at) throw new RequestError('Сериал уже изменили. Обновите данные редактора и проверьте номера серий.', 409);
    assertEpisodeSlotsAvailable(additions, existing);
    const claim = await DB.prepare("UPDATE uploads SET state = 'finalizing', release_id = ?, updated_at = ? WHERE user_id = ? AND state = 'ready' AND id IN (SELECT value FROM json_each(?)) RETURNING *")
      .bind(claimId, Date.now(), user.userId, JSON.stringify(ids)).all<UploadRow>();
    claimed = true;
    if (claim.results.length !== ids.length) throw new RequestError('Некоторые видео ещё не загружены или уже используются. Повторите загрузку.', 409);
    const now = Math.max(Date.now(), version + 1);
    const guard = "EXISTS (SELECT 1 FROM titles WHERE id = ? AND updated_at = ? AND owner_id IS ? AND kind = 'series' AND deleting_at IS NULL)";
    // Every write uses the OLD title version, which advances LAST. D1 executes
    // the batch atomically; a concurrent metadata edit or upload wins in full.
    const mediaRows = additions.map((episode) => {
      const upload = claim.results.find((item) => item.id === episode.uploadId)!;
      return { id: upload.id, seasonNumber: episode.seasonNumber, episodeNumber: episode.episodeNumber, episodeTitle: episode.episodeTitle, fileKey: upload.file_key, fileName: upload.file_name, contentType: upload.content_type, sizeBytes: upload.size_bytes };
    });
    const subtitleRows: Array<{ id: string; mediaId: string; label: string; language: string; fileKey: string }> = [];
    for (const { uploadId, file } of subtitles) {
      const id = crypto.randomUUID();
      const key = `subtitles/${uploadId}/${id}.vtt`;
      newKeys.push(key);
      await FILES.put(key, srtToVtt(await file.text()), { httpMetadata: { contentType: 'text/vtt; charset=utf-8' } });
      const language = (file.name.match(/\.([a-z]{2,3})\.(?:srt|vtt)$/i)?.[1] ?? 'ru').toLowerCase();
      subtitleRows.push({ id, mediaId: uploadId, label: file.name.replace(/\.(vtt|srt)$/i, ''), language, fileKey: key });
    }
    const guardValues = [titleId, version, title.owner_id];
    const statements = [DB.prepare(`INSERT INTO media (id, title_id, season_number, episode_number, episode_title, file_key, file_name, content_type, size_bytes, created_at)
      SELECT json_extract(item.value, '$.id'), ?, json_extract(item.value, '$.seasonNumber'), json_extract(item.value, '$.episodeNumber'), json_extract(item.value, '$.episodeTitle'), json_extract(item.value, '$.fileKey'), json_extract(item.value, '$.fileName'), json_extract(item.value, '$.contentType'), json_extract(item.value, '$.sizeBytes'), ?
      FROM json_each(?) AS item WHERE ${guard}`)
      .bind(titleId, now, JSON.stringify(mediaRows), ...guardValues)];
    if (subtitleRows.length) statements.push(DB.prepare(`INSERT INTO subtitles (id, media_id, label, language, file_key, created_at)
      SELECT json_extract(item.value, '$.id'), json_extract(item.value, '$.mediaId'), json_extract(item.value, '$.label'), json_extract(item.value, '$.language'), json_extract(item.value, '$.fileKey'), ?
      FROM json_each(?) AS item WHERE ${guard}`)
      .bind(now, JSON.stringify(subtitleRows), ...guardValues));
    statements.push(DB.prepare(`UPDATE uploads SET state = 'used', release_id = ?, updated_at = ? WHERE release_id = ? AND state = 'finalizing' AND ${guard}`).bind(titleId, now, claimId, titleId, version, title.owner_id));
    statements.push(DB.prepare(`UPDATE titles SET updated_at = ? WHERE id = ? AND updated_at = ? AND owner_id IS ? AND kind = 'series' AND deleting_at IS NULL RETURNING id`).bind(now, titleId, version, title.owner_id));
    const results = await DB.batch(statements);
    if (!results.at(-1)?.results.length) throw new RequestError('Сериал изменился во время загрузки. Обновите данные редактора и проверьте номера серий.', 409);
    committed = true;
    return NextResponse.json({ ok: true, title: (await readCatalog(titleId, user.userId))[0] });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (String(error).includes('UNIQUE constraint failed')) return NextResponse.json({ error: 'Эти файлы уже добавлены. Обновите данные редактора.', }, { status: 409 });
    console.error('episode addition failed', error);
    return NextResponse.json({ error: 'Не удалось добавить серии. Повторите попытку или обновите данные редактора.' }, { status: 500 });
  } finally {
    if (claimed && !committed) {
      const { DB, FILES } = await ensureSchema();
      await DB.prepare("UPDATE uploads SET state = 'ready', release_id = NULL WHERE release_id = ? AND state = 'finalizing'").bind(claimId).run().catch(() => undefined);
      if (newKeys.length) await FILES.delete(newKeys).catch(() => undefined);
    }
  }
}
