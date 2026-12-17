import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { EXPIRED_UNATTACHED_UPLOADS_SQL, UNATTACHED_UPLOAD_COUNT_SQL } from '../lib/upload-retention.ts';

test('files attached to resumable jobs do not exhaust or expire as abandoned uploads', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE uploads (id TEXT PRIMARY KEY, user_id TEXT, state TEXT, updated_at INTEGER);
      CREATE TABLE processing_jobs (user_id TEXT, state TEXT, upload_ids_json TEXT);
    `);
    for (const [id, state] of [['error-file', 'ready'], ['queued-file', 'ready'], ['done-file', 'ready'], ['cancelled-file', 'ready'], ['orphan-file', 'ready'], ['partial-file', 'uploading'], ['used-file', 'used']]) {
      db.prepare('INSERT INTO uploads VALUES (?, ?, ?, ?)').run(id, 'viewer', state, 1);
    }
    for (const [state, id] of [['error', 'error-file'], ['queued', 'queued-file'], ['done', 'done-file'], ['cancelled', 'cancelled-file']]) {
      db.prepare('INSERT INTO processing_jobs VALUES (?, ?, ?)').run('viewer', state, JSON.stringify([id]));
    }

    const count = db.prepare(`SELECT ${UNATTACHED_UPLOAD_COUNT_SQL} AS count`).get(null, 'viewer');
    assert.equal(count.count, 4);
    const expired = db.prepare(EXPIRED_UNATTACHED_UPLOADS_SQL).all('viewer', 2).map((row) => row.id).sort();
    assert.deepEqual(expired, ['cancelled-file', 'done-file', 'orphan-file', 'partial-file']);
  } finally { db.close(); }
});
