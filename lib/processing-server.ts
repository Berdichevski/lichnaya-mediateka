import { ensureSchema } from './server';
import { RequestError } from './request-security';
import { visibleJobState, type JobState, type OwnedJob, type ProcessingFile } from './processing';

export type StoredSubtitle = { index: number; id: string; key: string; label: string; language: string };
export type JobRow = { id: string; title_id: string; user_id: string; kind: 'film' | 'series'; run_id: string; files_json: string; subtitles_json: string; upload_ids_json: string; stream_manifests_json: string; state: JobState; percent: number | null; file_index: number; detail: string; created_at: number; updated_at: number; name: string; has_unpublished?: number };

export function ownedJob(row: JobRow): OwnedJob {
  const files = JSON.parse(row.files_json) as ProcessingFile[];
  return { id: row.id, titleId: row.title_id, name: row.name, kind: row.kind, runId: row.run_id, files, uploadIds: JSON.parse(row.upload_ids_json), state: visibleJobState(row.state, row.updated_at), percent: row.percent, fileIndex: row.file_index, fileCount: files.length, detail: row.detail, updatedAt: row.updated_at };
}
export async function getJob(id: string, userId: string, isAdmin = false) {
  const { DB } = await ensureSchema();
  const job = await DB.prepare('SELECT j.*, t.name FROM processing_jobs j JOIN titles t ON t.id = j.title_id WHERE j.id = ? AND j.user_id = ? AND (t.owner_id = ? OR ? = 1) AND t.deleting_at IS NULL').bind(id, userId, userId, Number(isAdmin)).first<JobRow>();
  if (!job) throw new RequestError('Загрузка не найдена или принадлежит другому пользователю.', 404);
  return job;
}
export async function readOwnJobRows(userId: string, isAdmin = false) {
  const { DB } = await ensureSchema();
  const rows = await DB.prepare(`SELECT j.*, t.name,
    EXISTS (SELECT 1 FROM json_each(j.upload_ids_json) ids JOIN uploads u ON u.id = ids.value
      WHERE ids.value IS NOT NULL AND u.user_id = j.user_id AND u.state = 'ready' AND NOT EXISTS (SELECT 1 FROM media m WHERE m.id = u.id)) AS has_unpublished
    FROM processing_jobs j JOIN titles t ON t.id = j.title_id WHERE j.user_id = ? AND (t.owner_id = ? OR ? = 1) AND t.deleting_at IS NULL AND (j.state != 'done' OR j.updated_at > ?) ORDER BY j.created_at DESC LIMIT 50`).bind(userId, userId, Number(isAdmin), Date.now() - 86400000).all<JobRow>();
  return rows.results;
}
export async function readOwnJobs(userId: string, isAdmin = false) {
  return (await readOwnJobRows(userId, isAdmin)).map(ownedJob);
}
