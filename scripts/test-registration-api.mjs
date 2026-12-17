import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { createPasswordHash } from '../lib/passwords.ts';

// Fixed local destination: never send test credentials or create accounts on production.
const origin = 'http://localhost:3000';
const inviteCode = process.env.RENFLIX_TEST_INVITE_CODE;
assert.ok(inviteCode, 'Set RENFLIX_TEST_INVITE_CODE to run local registration fixtures.');
const marker = randomUUID();
const email = `security-${marker}@renflix.test`;
const blockedEmail = `blocked-${marker}@renflix.test`;
const legacyEmail = `legacy-${marker}@renflix.test`;
const password = randomUUID();
const address = `2001:db8:${marker.slice(0, 4)}:${marker.slice(4, 8)}::1`;
const bucketKey = createHash('sha256').update(`registration:${address}`).digest('hex');
const hashKey = (scope, identity) => createHash('sha256').update(`${scope}:${identity}`).digest('hex');
const accountBucket = hashKey('login-account', email);
const ipBucket = hashKey('login-ip', address);
const extraIp = address.replace('::1', '::2');
const extraBuckets = new Set([accountBucket, ipBucket, hashKey('login-ip', extraIp), hashKey('login-account', legacyEmail)]);
const handles = [];
let cookie;

async function send(path, body, extraHeaders = {}) {
  return fetch(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': address, Origin: origin, ...extraHeaders }, body: typeof body === 'string' ? body : JSON.stringify(body), redirect: 'manual' });
}
async function expect(response, status) {
  // Do not print credentials, cookies, or the invitation code on failures.
  assert.equal(response.status, status, `${new URL(response.url).pathname}: expected ${status}, received ${response.status}`);
  assert.equal((await response.clone().text()).includes(inviteCode), false);
  return response;
}
async function localDatabase() {
  const folder = join(process.cwd(), '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
  for (const file of await readdir(folder)) {
    if (!file.endsWith('.sqlite')) continue;
    const db = new DatabaseSync(join(folder, file));
    handles.push(db);
    db.exec('PRAGMA busy_timeout = 5000');
    if (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='registration_attempts'").get()) return db;
  }
  throw new Error('Local registration database not found.');
}

let db;
try {
  const credentials = { email, password, displayName: 'Registration security fixture' };
  await expect(await send('/api/auth/register', credentials), 403);
  db = await localDatabase();
  db.exec('PRAGMA optimize');
  assert.equal(db.prepare('SELECT attempts FROM registration_attempts WHERE bucket_key = ?').get(bucketKey)?.attempts, 1, 'Local rate-limit fixture must have its own IP bucket.');
  await expect(await send('/api/auth/register', { ...credentials, inviteCode: 'REN-AAAA-AAAA-AAAA-AAAA' }), 403);
  assert.equal(db.prepare('SELECT id FROM users WHERE email = ?').get(email), undefined);
  await expect(await send('/api/auth/register', { ...credentials, inviteCode }, { Origin: 'https://attacker.example' }), 403);
  await expect(await send('/api/auth/register', { ...credentials, inviteCode }, { 'Sec-Fetch-Site': 'cross-site' }), 403);
  await expect(await send('/api/auth/register', '{}', { 'Content-Type': 'text/plain' }), 415);
  await expect(await send('/api/auth/register', 'broken JSON'), 400);
  await expect(await send('/api/auth/register', { data: 'x'.repeat(9000) }), 413);
  await expect(await send('/api/auth/register', { ...credentials, password: 'short6', inviteCode }), 400);

  const registered = await expect(await send('/api/auth/register', { ...credentials, inviteCode: inviteCode.toLowerCase() }), 201);
  assert.equal(registered.headers.get('cache-control'), 'no-store');
  const setCookie = registered.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  cookie = setCookie.split(';')[0];
  const account = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(email);
  assert.ok(account);
  assert.notEqual(account.password_hash, password);
  assert.equal(account.password_hash.includes(password), false);
  const session = db.prepare('SELECT token_hash FROM sessions WHERE user_id = ?').get(account.id);
  assert.notEqual(session.token_hash, cookie.split('=')[1]);
  await expect(await send('/api/auth/register', { ...credentials, inviteCode: 'wrong' }), 403);
  await expect(await send('/api/auth/register', { ...credentials, inviteCode }), 409);
  // Existing accounts do not need an invitation at login.
  await expect(await send('/api/auth/login', { email, password }), 200);
  await expect(await send('/api/auth/login', { email, password: 'incorrect' }), 401);
  await expect(await send('/api/auth/login', { email, password }, { Origin: 'https://attacker.example' }), 403);
  await expect(await send('/api/auth/login', { email, password }, { 'Sec-Fetch-Site': 'cross-site', 'x-middleware-subrequest': 'middleware' }), 403);
  await expect(await send('/api/auth/login', { email, password }, { 'Content-Type': 'text/plain' }), 415);
  await expect(await send('/api/auth/login', { email, password: 'x'.repeat(9000) }), 413);
  await expect(await send('/api/auth/login', 'invalid'), 400);
  db.prepare('INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), legacyEmail, 'Legacy fixture', await createPasswordHash('short6'), Date.now());
  await expect(await send('/api/auth/login', { email: legacyEmail, password: 'short6' }), 200);

  const authPage = await expect(await fetch(origin + '/auth'), 200);
  assert.equal(authPage.headers.get('x-frame-options'), 'DENY');
  assert.equal(authPage.headers.get('x-content-type-options'), 'nosniff');
  assert.match(authPage.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(authPage.headers.get('cache-control'), /no-store/);
  for (const path of ['/api/uploads', '/api/library', '/api/metadata', '/api/progress', '/api/auth/logout']) await expect(await send(path, {}, { Cookie: cookie, Origin: 'https://attacker.example' }), 403);
  await expect(await send('/api/metadata', { url: 'https://127.0.0.1/film/123/' }, { Cookie: cookie }), 400);
  extraBuckets.add(hashKey('upload-init', account.id));
  const pendingInsert = db.prepare("INSERT INTO uploads (id, user_id, file_key, file_name, content_type, size_bytes, multipart_id, state, created_at, updated_at) VALUES (?, ?, ?, 'fixture.mp4', 'video/mp4', 100, 'security-fixture', 'uploading', ?, ?)");
  for (let index = 0; index < 60; index++) pendingInsert.run(randomUUID(), account.id, `security-fixture/${marker}/${index}`, Date.now(), Date.now());
  await expect(await send('/api/uploads', { name: 'extra.mp4', size: 100 }, { Cookie: cookie }), 409);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM uploads WHERE user_id = ? AND multipart_id = 'security-fixture'").get(account.id).count, 60);
  db.prepare("DELETE FROM uploads WHERE user_id = ? AND multipart_id = 'security-fixture'").run(account.id);

  await expect(await fetch(origin + '/api/catalog', { headers: { Cookie: cookie } }), 200);
  await expect(await send('/api/auth/logout', {} , { Cookie: cookie }), 200);
  await expect(await fetch(origin + '/api/catalog', { headers: { Cookie: cookie } }), 401);
  for (const path of ['/api/catalog', '/api/progress?mediaId=missing', '/api/media/missing', '/api/subtitles/missing']) await expect(await fetch(origin + path), 401);
  for (const path of ['/api/uploads', '/api/library', '/api/metadata', '/api/progress']) await expect(await send(path, {}), 401);
  await expect(await fetch(origin + '/api/catalog', { headers: { 'oai-authenticated-user-id': account.id, 'oai-authenticated-user-email': email } }), 401);
  await expect(await fetch(origin + '/api/catalog', { headers: { Cookie: 'renflix_session=invalid' } }), 401);

  // Count requests from the fixture's isolated bucket; do not modify real users' limits.
  const attempts = db.prepare('SELECT attempts FROM registration_attempts WHERE bucket_key = ?').get(bucketKey).attempts;
  const parallel = await Promise.all(Array.from({ length: 20 - attempts }, () => send('/api/auth/register', { email: blockedEmail, password, inviteCode: 'wrong' })));
  for (const response of parallel) await expect(response, 403);
  const limited = await expect(await send('/api/auth/register', { email: blockedEmail, password, inviteCode }), 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  assert.equal(db.prepare('SELECT id FROM users WHERE email = ?').get(blockedEmail), undefined);
  // Expiration allows a fresh window without a long sleep.
  db.prepare('UPDATE registration_attempts SET expires_at = ? WHERE bucket_key = ?').run(Date.now() - 1, bucketKey);
  await expect(await send('/api/auth/register', { email: blockedEmail, password, inviteCode: 'wrong' }), 403);
  assert.equal(db.prepare('SELECT attempts FROM registration_attempts WHERE bucket_key = ?').get(bucketKey).attempts, 1);
  const loginAttempts = db.prepare('SELECT attempts FROM request_limits WHERE bucket_key = ?').get(accountBucket).attempts;
  const failures = await Promise.all(Array.from({ length: 20 - loginAttempts }, () => send('/api/auth/login', { email, password: 'wrong' })));
  for (const response of failures) await expect(response, 401);
  const throttled = await expect(await send('/api/auth/login', { email, password }), 429);
  assert.ok(Number(throttled.headers.get('retry-after')) > 0);
  await expect(await send('/api/auth/login', { email, password }, { 'CF-Connecting-IP': extraIp }), 429);
  db.prepare('UPDATE request_limits SET expires_at = ? WHERE bucket_key = ?').run(Date.now() - 1, accountBucket);
  await expect(await send('/api/auth/login', { email, password }), 200);
  // Exercise the IP cap without attempting passwords against any real account.
  db.prepare('UPDATE request_limits SET attempts = 60 WHERE bucket_key = ?').run(ipBucket);
  await expect(await send('/api/auth/login', { email: blockedEmail, password }), 429);
  console.log('PASS: invite enforcement, stronger new passwords, legacy login, origin/body guards, session access, security headers, registration/login throttles and expiry.');
} finally {
  // Remove only this run's throwaway account and limit bucket.
  if (db) {
    for (const target of [email, blockedEmail, legacyEmail]) {
      db.prepare("DELETE FROM uploads WHERE user_id IN (SELECT id FROM users WHERE email = ?) AND multipart_id = 'security-fixture'").run(target);
      db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = ?)').run(target);
      db.prepare('DELETE FROM users WHERE email = ?').run(target);
    }
    db.prepare('DELETE FROM registration_attempts WHERE bucket_key = ?').run(bucketKey);
    for (const key of extraBuckets) db.prepare('DELETE FROM request_limits WHERE bucket_key = ?').run(key);
  }
  for (const handle of handles) handle.close();
}
