import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

// Local fixtures only: never create accounts or upload test files to production.
const origin = 'http://localhost:3000';
const accounts = [0, 1].map(() => {
  const token = randomBytes(32).toString('base64url');
  return { id: randomUUID(), cookie: `renflix_session=${token}`, hash: createHash('sha256').update(token).digest('base64url') };
});
const request = (path, init = {}, account = accounts[0]) => fetch(origin + path, {
  ...init, signal: AbortSignal.timeout(30_000),
  headers: { Origin: origin, ...(account ? { Cookie: account.cookie } : {}), ...init.headers },
});
async function expect(response, status) {
  assert.equal(response.status, status, `${new URL(response.url).pathname}: expected ${status}, received ${response.status}`);
  return response;
}
async function usage(account) {
  const response = await expect(await request('/api/storage', {}, account), 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const { storage } = await response.json();
  assert.equal(Number.isSafeInteger(storage.usedBytes), true);
  assert.equal('objects' in storage, false, 'Only aggregate data is exposed.');
  return storage;
}

let db;
let uploadId;
try {
  await expect(await request('/api/storage', {}, null), 401);
  await expect(await request('/api/storage'), 401); // Initializes local schema, but grants no access.
  const folder = join(process.cwd(), '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
  for (const name of await readdir(folder)) {
    if (!name.endsWith('.sqlite')) continue;
    const candidate = new DatabaseSync(join(folder, name));
    candidate.exec('PRAGMA busy_timeout = 5000');
    if (candidate.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()) { db = candidate; break; }
    candidate.close();
  }
  assert.ok(db, 'Local fixture database is missing.');
  for (const account of accounts) {
    db.prepare('INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(account.id, `storage-${account.id}@renflix.test`, 'Storage test fixture', 'local-test-no-password', Date.now());
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(account.hash, account.id, Date.now() + 300_000, Date.now());
  }
  const before = await usage();
  const bytes = new Uint8Array(177).fill(42);
  const started = await expect(await request('/api/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'storage-fixture.mp4', size: bytes.length }) }), 200);
  uploadId = (await started.json()).id;
  await expect(await request(`/api/uploads/${uploadId}?part=1`, { method: 'PUT', body: bytes }), 200);
  assert.equal((await usage()).usedBytes, before.usedBytes, 'Unfinished multipart uploads are explicitly excluded.');
  await expect(await request(`/api/uploads/${uploadId}`, { method: 'POST' }), 200);
  const uploaded = await usage();
  assert.equal(uploaded.usedBytes, before.usedBytes + bytes.length);
  assert.equal(uploaded.objectCount, before.objectCount + 1);
  assert.equal((await usage(accounts[1])).usedBytes, uploaded.usedBytes, 'Shared storage is the same for every profile.');
  await expect(await request(`/api/uploads/${uploadId}`, { method: 'DELETE' }), 200);
  uploadId = null;
  assert.equal((await usage()).usedBytes, before.usedBytes, 'Deleted files stop counting.');
  console.log('Storage API passed: auth, real R2 bytes, shared totals, incomplete uploads, deletion and no-store.');
} finally {
  if (uploadId) await expect(await request(`/api/uploads/${uploadId}`, { method: 'DELETE' }), 200);
  if (db) {
    for (const account of accounts) {
      for (const scope of ['storage-usage', 'upload-init']) db.prepare('DELETE FROM request_limits WHERE bucket_key = ?').run(createHash('sha256').update(`${scope}:${account.id}`).digest('hex'));
      db.prepare('DELETE FROM sessions WHERE token_hash = ? AND user_id = ?').run(account.hash, account.id);
      db.prepare('DELETE FROM users WHERE id = ? AND email = ?').run(account.id, `storage-${account.id}@renflix.test`);
    }
    db.close();
  }
}
