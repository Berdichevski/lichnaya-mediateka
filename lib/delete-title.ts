import { ensureSchema } from './server';
import { RequestError } from './request-security';
import { deleteTitleFiles } from './delete-title-files';

type DeletingTitle = { name: string; owner_id: string | null; updated_at: number; deleting_at: number | null };

export async function deleteTitle(titleId: string, userId: string, version: number, confirmedName: string, isAdmin = false) {
  const { DB, FILES } = await ensureSchema();
  let title = await DB.prepare('SELECT name, owner_id, updated_at, deleting_at FROM titles WHERE id = ?').bind(titleId).first<DeletingTitle>();
  if (!title) return false; // A retry after a lost successful response is harmless.
  if (!isAdmin && title.owner_id !== userId) throw new RequestError('Удалять можно только свои загрузки.', 403);
  if (confirmedName !== title.name) throw new RequestError('Название изменилось. Обновите список и подтвердите удаление ещё раз.', 409);
  if (title.deleting_at === null) {
    if (version !== title.updated_at) throw new RequestError('Релиз изменился. Обновите список перед удалением.', 409);
    const stamp = Math.max(Date.now(), version + 1);
    const result = await DB.batch([
      DB.prepare(`UPDATE titles SET deleting_at = ?, updated_at = ? WHERE id = ? AND owner_id IS ? AND updated_at = ? AND deleting_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM processing_jobs WHERE title_id = ? AND state IN ('queued', 'preparing', 'converting', 'uploading', 'saving')) RETURNING id`)
        .bind(stamp, stamp, titleId, title.owner_id, version, titleId),
      // Claim complete but unpublished files from cancelled/failed tasks before
      // another submission can reuse them. Files already used elsewhere stay put.
      DB.prepare(`UPDATE uploads SET state = 'deleting', release_id = ?, updated_at = ? WHERE state = 'ready'
        AND EXISTS (SELECT 1 FROM processing_jobs j, json_each(j.upload_ids_json) WHERE j.title_id = ? AND j.user_id = uploads.user_id AND value = uploads.id)
        AND EXISTS (SELECT 1 FROM titles WHERE id = ? AND owner_id IS ? AND deleting_at = ?)`)
        .bind(titleId, stamp, titleId, titleId, title.owner_id, stamp),
    ]);
    if (!result[0].results.length) throw new RequestError('Релиз изменился или ещё обрабатывается. Обновите профиль; активную обработку сначала отмените в «Загрузках».', 409);
    title = { ...title, deleting_at: stamp };
  }

  // Keep the locked title and all file references until R2 confirms deletion.
  // Failure or a closed tab leaves a durable, owner-only retry in the profile.
  const [files, media, jobs] = await Promise.all([
    // Separate statements respect D1's small compound-SELECT limit.
    DB.batch<{ file_key: string }>([
      DB.prepare("SELECT file_key FROM media WHERE title_id = ? AND file_key != ''").bind(titleId),
      DB.prepare('SELECT v.file_key FROM media_variants v JOIN media m ON m.id = v.media_id WHERE m.title_id = ?').bind(titleId),
      DB.prepare('SELECT s.file_key FROM subtitles s JOIN media m ON m.id = s.media_id WHERE m.title_id = ?').bind(titleId),
      DB.prepare('SELECT poster_key AS file_key FROM titles WHERE id = ? AND poster_key IS NOT NULL').bind(titleId),
      DB.prepare('SELECT file_key FROM uploads WHERE release_id = ?').bind(titleId),
      DB.prepare("SELECT json_extract(s.value, '$.key') AS file_key FROM processing_jobs j, json_each(j.subtitles_json) s WHERE j.title_id = ?").bind(titleId),
    ]),
    DB.prepare('SELECT id FROM media WHERE title_id = ?').bind(titleId).all<{ id: string }>(),
    DB.prepare('SELECT id FROM processing_jobs WHERE title_id = ?').bind(titleId).all<{ id: string }>(),
  ]);
  await deleteTitleFiles(FILES, files.flatMap((result) => result.results.map((row) => row.file_key)), [
    `posters/${titleId}/`, ...media.results.map((row) => `subtitles/${row.id}/`), ...jobs.results.map((row) => `subtitles/jobs/${row.id}/`),
  ]);

  const guard = 'EXISTS (SELECT 1 FROM titles WHERE id = ?1 AND owner_id IS ?2 AND deleting_at = ?3)';
  const values = [titleId, title.owner_id, title.deleting_at];
  await DB.batch([
    DB.prepare(`DELETE FROM uploads WHERE (release_id = ?1 OR id IN (SELECT id FROM media WHERE title_id = ?1) OR id IN (SELECT v.id FROM media_variants v JOIN media m ON m.id = v.media_id WHERE m.title_id = ?1)) AND ${guard}`).bind(...values),
    DB.prepare(`DELETE FROM progress WHERE media_id IN (SELECT id FROM media WHERE title_id = ?1) AND ${guard}`).bind(...values),
    DB.prepare(`DELETE FROM subtitles WHERE media_id IN (SELECT id FROM media WHERE title_id = ?1) AND ${guard}`).bind(...values),
    DB.prepare(`DELETE FROM media_variants WHERE media_id IN (SELECT id FROM media WHERE title_id = ?1) AND ${guard}`).bind(...values),
    DB.prepare(`DELETE FROM processing_jobs WHERE title_id = ?1 AND ${guard}`).bind(...values),
    DB.prepare(`DELETE FROM media WHERE title_id = ?1 AND ${guard}`).bind(...values),
    DB.prepare('DELETE FROM titles WHERE id = ?1 AND owner_id IS ?2 AND deleting_at = ?3').bind(...values),
  ]);
  return true;
}
