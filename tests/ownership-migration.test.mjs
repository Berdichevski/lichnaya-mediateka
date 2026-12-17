import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';

test('migration restores proven uploader ownership; unknown or mixed ownership stays locked', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE titles (id TEXT PRIMARY KEY); CREATE TABLE media (id TEXT PRIMARY KEY, title_id TEXT); CREATE TABLE uploads (id TEXT PRIMARY KEY, user_id TEXT, state TEXT);`);
    for (const id of ['known', 'mixed', 'unknown', 'partial']) db.prepare('INSERT INTO titles VALUES (?)').run(id);
    for (const [id, title, owner] of [['a', 'known', 'alice'], ['b', 'known', 'alice'], ['c', 'mixed', 'alice'], ['d', 'mixed', 'bob'], ['e', 'unknown', null], ['f', 'partial', 'alice'], ['g', 'partial', null]]) {
      db.prepare('INSERT INTO media VALUES (?, ?)').run(id, title);
      if (owner) db.prepare("INSERT INTO uploads VALUES (?, ?, 'used')").run(id, owner);
    }
    db.exec(await readFile(new URL('../drizzle/0007_chief_bastion.sql', import.meta.url), 'utf8'));
    assert.equal(db.prepare("SELECT owner_id FROM titles WHERE id='known'").get().owner_id, 'alice');
    for (const id of ['mixed', 'unknown', 'partial']) assert.equal(db.prepare('SELECT owner_id FROM titles WHERE id=?').get(id).owner_id, null);
    assert.ok(db.prepare("EXPLAIN QUERY PLAN SELECT * FROM media_variants WHERE media_id = 'a' ORDER BY height DESC").all().some((row) => row.detail.includes('idx_media_variants_media_height')));
  } finally { db.close(); }
});
