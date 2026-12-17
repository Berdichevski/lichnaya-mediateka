import { ensureSchema } from './server';
import { UPLOAD_CHUNK_BYTES } from './video-formats';
import { EXPIRED_UNATTACHED_UPLOADS_SQL } from './upload-retention';

export type UploadRow = {
  id: string; user_id: string; file_key: string; file_name: string;
  content_type: string; size_bytes: number; multipart_id: string;
  parts_json: string; state: string; release_id: string | null; updated_at: number;
};

export function validUploadId(id: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

export function expectedPartSize(size: number, part: number) {
  if (!Number.isInteger(part) || part < 1 || part > Math.ceil(size / UPLOAD_CHUNK_BYTES)) return 0;
  return Math.min(UPLOAD_CHUNK_BYTES, size - (part - 1) * UPLOAD_CHUNK_BYTES);
}

export async function readUpload(id: string, userId: string) {
  if (!validUploadId(id)) return null;
  const { DB } = await ensureSchema();
  return DB.prepare('SELECT * FROM uploads WHERE id = ?1 AND user_id = ?2').bind(id, userId).first<UploadRow>();
}

export async function discardUpload(row: UploadRow) {
  const { DB, FILES } = await ensureSchema();
  // Claim cancellation before touching storage; a published or finalizing file
  // must not be deletable by a delayed cancel request.
  const result = await DB.prepare("UPDATE uploads SET state = 'deleting' WHERE id = ?1 AND user_id = ?2 AND state IN ('uploading', 'ready', 'deleting') RETURNING id")
    .bind(row.id, row.user_id).first();
  if (!result) return false;
  await FILES.resumeMultipartUpload(row.file_key, row.multipart_id).abort().catch(() => undefined);
  await FILES.delete(row.file_key);
  await DB.prepare("DELETE FROM uploads WHERE id = ?1 AND state = 'deleting'").bind(row.id).run();
  return true;
}

export async function cleanExpiredUploads(userId: string) {
  const { DB } = await ensureSchema();
  await DB.prepare("UPDATE uploads SET state = 'ready', release_id = NULL WHERE user_id = ?1 AND state = 'finalizing' AND updated_at < ?2 AND NOT EXISTS (SELECT 1 FROM media WHERE media.id = uploads.id) AND NOT EXISTS (SELECT 1 FROM media_variants WHERE media_variants.id = uploads.id)")
    .bind(userId, Date.now() - 24 * 60 * 60 * 1000).run();
  const expired = await DB.prepare(EXPIRED_UNATTACHED_UPLOADS_SQL)
    .bind(userId, Date.now() - 24 * 60 * 60 * 1000).all<UploadRow>();
  for (const row of expired.results) await discardUpload(row).catch(() => undefined);
}
