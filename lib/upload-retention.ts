// Completed files already recorded by a resumable processing job are not
// abandoned uploads. They must survive long queues and must not consume the
// small safety allowance reserved for genuinely unattached files.
export const UNATTACHED_UPLOAD_COUNT_SQL = `(SELECT COUNT(*) FROM uploads pending
  WHERE pending.user_id = ?2 AND pending.state != 'used'
  AND NOT (pending.state = 'ready' AND EXISTS (
    SELECT 1 FROM processing_jobs job, json_each(job.upload_ids_json) item
    WHERE job.user_id = ?2 AND job.state NOT IN ('done', 'cancelled') AND item.value = pending.id
  )))`;

export const EXPIRED_UNATTACHED_UPLOADS_SQL = `SELECT pending.* FROM uploads pending
  WHERE pending.user_id = ?1 AND pending.updated_at < ?2 AND pending.state IN ('uploading', 'ready', 'deleting')
  AND NOT (pending.state = 'ready' AND EXISTS (
    SELECT 1 FROM processing_jobs job, json_each(job.upload_ids_json) item
    WHERE job.user_id = ?1 AND job.state NOT IN ('done', 'cancelled') AND item.value = pending.id
  )) LIMIT 10`;
