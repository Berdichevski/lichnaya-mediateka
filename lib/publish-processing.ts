import { canManageTitle } from './admin-access';
import { assertEpisodeSlotsAvailable } from './episode-additions';
import { parseStreamPackage, type StreamPackage } from './media-package';
import { ownedJob, type JobRow, type StoredSubtitle } from './processing-server';
import { RequestError } from './request-security';
import { ensureSchema } from './server';
import { validUploadId, type UploadRow } from './uploads';

type ExistingMedia = { id: string; seasonNumber: number | null; episodeNumber: number | null };

/**
 * Makes completed files playable immediately. The processing job remains open,
 * so a large season can keep converting while earlier episodes are already in
 * the catalogue.
 */
export async function publishProcessingFiles(row: JobRow, indexes: number[], user: { userId: string; isAdmin: boolean }) {
  const job = ownedJob(row);
  const selected = [...new Set(indexes)].sort((a, b) => a - b);
  if (!selected.length || selected.some((index) => !Number.isInteger(index) || index < 0 || index >= job.fileCount)) throw new RequestError('Некорректный список готовых видео.', 400);
  const ids = selected.map((index) => job.uploadIds[index]);
  if (ids.some((id) => !id || !validUploadId(id)) || new Set(ids).size !== ids.length) throw new RequestError('Видео ещё не загружено.', 409);

  const { DB } = await ensureSchema();
  const title = await DB.prepare('SELECT kind, owner_id, updated_at FROM titles WHERE id = ? AND deleting_at IS NULL').bind(job.titleId).first<{ kind: string; owner_id: string; updated_at: number }>();
  if (!title || !canManageTitle(user, title.owner_id) || title.kind !== job.kind) throw new RequestError('Тип релиза изменился. Проверьте редактор.', 409);
  const uploads = await DB.prepare(`SELECT * FROM uploads WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))
    AND (state = 'ready' OR (state IN ('finalizing', 'used') AND release_id = ?))`).bind(user.userId, JSON.stringify(ids), job.titleId).all<UploadRow>();
  if (uploads.results.length !== ids.length) throw new RequestError('Видео ещё не готово или уже используется другим релизом.', 409);

  const storedManifests = JSON.parse(row.stream_manifests_json || '[]') as Array<unknown | null>;
  const manifests = new Map<number, StreamPackage | null>();
  for (const index of selected) {
    const upload = uploads.results.find((item) => item.id === job.uploadIds[index])!;
    try { manifests.set(index, storedManifests[index] == null ? null : parseStreamPackage(storedManifests[index], Number(upload.size_bytes))); }
    catch { throw new RequestError('Описание медиадорожек повреждено. Перезапустите обработку исходного файла.', 409); }
  }

  const existing = await DB.prepare('SELECT id, season_number AS seasonNumber, episode_number AS episodeNumber FROM media WHERE title_id = ?').bind(job.titleId).all<ExistingMedia>();
  const existingIds = new Set(existing.results.map((item) => item.id));
  const missing = selected.filter((index) => !existingIds.has(job.uploadIds[index]!));
  const selectedIds = new Set(ids as string[]);
  const foreignExisting = existing.results.filter((item) => !selectedIds.has(item.id));
  if (job.kind === 'series') assertEpisodeSlotsAvailable(missing.map((index) => job.files[index]), foreignExisting);
  else if (missing.length && foreignExisting.length) throw new RequestError('У фильма уже есть видео.', 409);
  if (!missing.length) return;

  const mediaRows = missing.map((index) => {
    const upload = uploads.results.find((item) => item.id === job.uploadIds[index])!;
    return {
      id: upload.id,
      seasonNumber: job.files[index].seasonNumber,
      episodeNumber: job.files[index].episodeNumber,
      episodeTitle: job.files[index].episodeTitle,
      fileKey: upload.file_key,
      fileName: upload.file_name,
      contentType: upload.content_type,
      sizeBytes: upload.size_bytes,
      streamManifest: manifests.get(index) ? JSON.stringify(manifests.get(index)) : null,
    };
  });
  const subtitleRows = (JSON.parse(row.subtitles_json) as StoredSubtitle[])
    .filter((subtitle) => missing.includes(subtitle.index))
    .map((subtitle) => ({ id: subtitle.id, mediaId: job.uploadIds[subtitle.index], label: subtitle.label, language: subtitle.language, fileKey: subtitle.key }));
  const now = Math.max(Date.now(), Number(title.updated_at) + 1);
  const mediaJson = JSON.stringify(mediaRows);
  const idJson = JSON.stringify(mediaRows.map((item) => item.id));
  const ownerGuard = 'EXISTS (SELECT 1 FROM titles t WHERE t.id = ? AND (t.owner_id = ? OR ? = 1) AND t.deleting_at IS NULL)';
  const jobGuard = "EXISTS (SELECT 1 FROM processing_jobs p WHERE p.id = ? AND p.run_id = ? AND p.state NOT IN ('done', 'cancelled'))";
  const slotGuard = job.kind === 'series'
    ? `NOT EXISTS (SELECT 1 FROM media old WHERE old.title_id = ? AND old.season_number = json_extract(item.value, '$.seasonNumber') AND old.episode_number = json_extract(item.value, '$.episodeNumber') AND old.id != json_extract(item.value, '$.id'))`
    : `NOT EXISTS (SELECT 1 FROM media old WHERE old.title_id = ? AND old.id != json_extract(item.value, '$.id'))`;
  const guardValues = [job.titleId, user.userId, Number(user.isAdmin), job.id, job.runId, job.titleId];
  const statements = [DB.prepare(`UPDATE uploads SET state = 'finalizing', release_id = ?, updated_at = ?
    WHERE user_id = ? AND state = 'ready' AND id IN (SELECT value FROM json_each(?))`)
    .bind(job.titleId, now, user.userId, idJson),
  DB.prepare(`INSERT OR IGNORE INTO media (id, title_id, season_number, episode_number, episode_title, file_key, file_name, content_type, size_bytes, stream_manifest, created_at)
    SELECT json_extract(item.value, '$.id'), ?, json_extract(item.value, '$.seasonNumber'), json_extract(item.value, '$.episodeNumber'), json_extract(item.value, '$.episodeTitle'), json_extract(item.value, '$.fileKey'), json_extract(item.value, '$.fileName'), json_extract(item.value, '$.contentType'), json_extract(item.value, '$.sizeBytes'), json_extract(item.value, '$.streamManifest'), ?
    FROM json_each(?) AS item WHERE ${ownerGuard} AND ${jobGuard} AND ${slotGuard}
    AND EXISTS (SELECT 1 FROM uploads u WHERE u.id = json_extract(item.value, '$.id') AND u.user_id = ? AND u.state = 'finalizing' AND u.release_id = ?)`)
    .bind(job.titleId, now, mediaJson, ...guardValues, user.userId, job.titleId)];
  if (subtitleRows.length) statements.push(DB.prepare(`INSERT OR IGNORE INTO subtitles (id, media_id, label, language, file_key, created_at)
    SELECT json_extract(item.value, '$.id'), json_extract(item.value, '$.mediaId'), json_extract(item.value, '$.label'), json_extract(item.value, '$.language'), json_extract(item.value, '$.fileKey'), ?
    FROM json_each(?) AS item WHERE EXISTS (SELECT 1 FROM media m WHERE m.id = json_extract(item.value, '$.mediaId') AND m.title_id = ?)`)
    .bind(now, JSON.stringify(subtitleRows), job.titleId));
  statements.push(DB.prepare(`UPDATE uploads SET state = 'used', release_id = ?, updated_at = ? WHERE user_id = ? AND state = 'finalizing' AND release_id = ? AND id IN (SELECT value FROM json_each(?))
    AND EXISTS (SELECT 1 FROM media m WHERE m.id = uploads.id AND m.title_id = ?)`)
    .bind(job.titleId, now, user.userId, job.titleId, idJson, job.titleId));
  statements.push(DB.prepare(`UPDATE titles SET updated_at = ? WHERE id = ? AND ${ownerGuard} AND EXISTS (SELECT 1 FROM media m WHERE m.title_id = titles.id AND m.id IN (SELECT value FROM json_each(?)))`)
    .bind(now, job.titleId, job.titleId, user.userId, Number(user.isAdmin), idJson));
  await DB.batch(statements);

  const published = await DB.prepare('SELECT id FROM media WHERE title_id = ? AND id IN (SELECT value FROM json_each(?))').bind(job.titleId, idJson).all<{ id: string }>();
  if (published.results.length !== mediaRows.length) {
    await DB.prepare("UPDATE uploads SET state = 'ready', release_id = NULL WHERE user_id = ? AND state = 'finalizing' AND release_id = ? AND id IN (SELECT value FROM json_each(?))")
      .bind(user.userId, job.titleId, idJson).run().catch(() => undefined);
    throw new RequestError('Одна из серий заняла уже существующий номер. Обновите редактор.', 409);
  }
}
