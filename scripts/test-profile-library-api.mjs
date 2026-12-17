import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

// Isolated LOCAL fixtures. Never register accounts or delete content on production.
const origin = 'http://localhost:3000';
const accounts = [0, 1].map(() => {
  const token = randomBytes(32).toString('base64url');
  return { id: randomUUID(), cookie: `renflix_session=${token}`, hash: createHash('sha256').update(token).digest('base64url') };
});
const uploads = [];
const request = (path, init = {}, account = accounts[0]) => fetch(origin + path, {
  ...init, signal: AbortSignal.timeout(30_000),
  headers: { Origin: origin, ...(account ? { Cookie: account.cookie } : {}), ...init.headers },
});
const json = (path, body, method = 'POST', account = accounts[0], headers = {}) => request(path, {
  method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
}, account);
async function expect(response, status) {
  assert.equal(response.status, status, `${new URL(response.url).pathname}: ${await response.clone().text()}`);
  return response;
}
async function getTitle(id, account = accounts[0]) {
  return (await (await expect(await request(`/api/library/${id}`, {}, account), 200)).json()).title;
}
async function list(account = accounts[0]) {
  const response = await expect(await request('/api/profile/library', {}, account), 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  return (await response.json()).titles;
}
async function usage() {
  return (await (await expect(await request('/api/storage'), 200)).json()).storage;
}
async function upload(size, account = accounts[0]) {
  const bytes = new Uint8Array(size).fill(42);
  const { id } = await (await expect(await json('/api/uploads', { name: 'profile-fixture.mp4', size }, 'POST', account), 200)).json();
  uploads.push({ id, account });
  await expect(await request(`/api/uploads/${id}?part=1`, { method: 'PUT', body: bytes }, account), 200);
  await expect(await request(`/api/uploads/${id}`, { method: 'POST' }, account), 200);
  return id;
}
const coverBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9xkAAAAASUVORK5CYII=', 'base64');
const cover = () => new File([coverBytes], 'cover.png', { type: 'image/png' });
const subtitle = () => new File(['1\n00:00:00,000 --> 00:00:01,000\nProfile fixture\n'], 'fixture.ru.srt');
async function createTitle(kind, ids, account = accounts[0]) {
  const form = new FormData();
  form.set('name', `Profile ${kind} fixture ${randomUUID()}`);
  form.set('kind', kind); form.set('season', '1'); form.set('poster', cover());
  for (const id of ids) form.append('videoUploadIds', id);
  form.append('subtitles', subtitle());
  const { titleId } = await (await expect(await request('/api/library', { method: 'POST', body: form }, account), 200)).json();
  return getTitle(titleId, account);
}
const remove = (title, account = accounts[0], overrides = {}) => json(`/api/library/${title.id}`, { updatedAt: title.updatedAt, confirmedName: title.name, ...overrides }, 'DELETE', account);

let db;
try {
  await expect(await request('/api/profile/library', {}, null), 401);
  await expect(await remove({ id: randomUUID(), name: 'Not real', updatedAt: 1 }, null), 401);
  await expect(await request('/api/profile/library'), 401); // Initializes schema only.
  const folder = join(process.cwd(), '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
  for (const name of await readdir(folder)) {
    if (!name.endsWith('.sqlite')) continue;
    const candidate = new DatabaseSync(join(folder, name));
    candidate.exec('PRAGMA busy_timeout = 5000');
    if (candidate.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()) { db = candidate; break; }
    candidate.close();
  }
  assert.ok(db);
  for (const account of accounts) {
    db.prepare('INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(account.id, `profile-${account.id}@renflix.test`, 'Profile fixture', 'local-test-no-password', Date.now());
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(account.hash, account.id, Date.now() + 600_000, Date.now());
  }
  assert.deepEqual(await list(), []);
  const baseline = await usage();
  const episode1 = await upload(177);
  let series = await createTitle('series', [episode1]);
  const otherVideo = await upload(203, accounts[1]);
  const otherFilm = await createTitle('film', [otherVideo], accounts[1]);
  const afterOther = await usage();
  assert.equal((await list()).length, 1);
  assert.equal((await list(accounts[1]))[0].id, otherFilm.id);
  await expect(await remove(series, accounts[1]), 403);
  await expect(await remove(otherFilm), 403);
  await expect(await remove(series, accounts[0], { confirmedName: 'Wrong title' }), 409);
  await expect(await remove(series, accounts[0], { updatedAt: 0 }), 409);
  await expect(await json(`/api/library/${series.id}`, { updatedAt: series.updatedAt, confirmedName: series.name }, 'DELETE', accounts[0], { Origin: 'https://evil.example' }), 403);

  // Add season two and a quality variant; replace the cover, retaining the old one.
  const episode2 = await upload(289);
  const addition = new FormData();
  addition.set('updatedAt', String(series.updatedAt));
  addition.set('episodes', JSON.stringify([{ uploadId: episode2, seasonNumber: 2, episodeNumber: 1, episodeTitle: 'Season two' }]));
  await expect(await request(`/api/library/${series.id}/episodes`, { method: 'POST', body: addition }), 200);
  const stale = series;
  series = await getTitle(series.id);
  await expect(await remove(stale), 409);
  const variant = await upload(93);
  await expect(await json(`/api/media/${episode1}/qualities`, { uploadId: variant, width: 854, height: 480, durationSeconds: 100 }), 200);
  const edit = new FormData();
  // Maximum legal title length must still be deletable.
  edit.set('name', 'Я'.repeat(300)); edit.set('kind', 'series'); edit.set('updatedAt', String(series.updatedAt));
  edit.set('episodes', JSON.stringify(series.media.map((item) => ({ id: item.id, seasonNumber: item.seasonNumber, episodeNumber: item.episodeNumber, episodeTitle: item.episodeTitle }))));
  edit.set('poster', cover());
  await expect(await request(`/api/library/${series.id}`, { method: 'PATCH', body: edit }), 200);
  series = await getTitle(series.id);
  const owned = (await list())[0];
  assert.equal(owned.mediaCount, 2);
  assert.equal(owned.videoBytes, 177 + 289 + 93);
  assert.equal(owned.processing, false);
  assert.equal(owned.deleting, false);
  for (const account of accounts) await expect(await json('/api/progress', { mediaId: episode1, positionSeconds: 42, durationSeconds: 100 }, 'POST', account), 200);

  // Cancelled processing tasks may contain complete unpublished video and subtitles.
  const jobId = randomUUID(); const runId = randomUUID();
  const jobForm = new FormData();
  jobForm.set('jobId', jobId); jobForm.set('runId', runId);
  jobForm.set('titleId', series.id); jobForm.set('updatedAt', String(series.updatedAt));
  jobForm.set('files', JSON.stringify([{ name: 'pending.mp4', size: 113, seasonNumber: 3, episodeNumber: 1, episodeTitle: 'Pending' }]));
  jobForm.set('subtitles:0', subtitle());
  await expect(await request('/api/processing', { method: 'POST', body: jobForm }), 200);
  assert.equal((await list())[0].processing, true);
  await expect(await remove(series), 409);
  assert.equal(db.prepare('SELECT deleting_at FROM titles WHERE id = ?').get(series.id).deleting_at, null);
  const pendingUpload = await upload(113);
  await expect(await json(`/api/processing/${jobId}`, { action: 'file', runId, index: 0, uploadId: pendingUpload }, 'PATCH'), 200);
  await expect(await json(`/api/processing/${jobId}`, { action: 'cancel', runId }, 'PATCH'), 200);
  assert.equal((await list())[0].processing, false);
  const beforeDelete = await usage();
  assert.ok(beforeDelete.usedBytes > afterOther.usedBytes + 289 + 93 + 113);
  await expect(await remove(series), 200);
  await expect(await remove(series), 200); // Lost successful response can be retried.
  assert.deepEqual(await list(), []);
  await expect(await request(`/api/library/${series.id}`), 404);
  await expect(await request(`/api/media/${episode1}`), 404);
  await expect(await request(`/api/media/${episode2}`), 404);
  await expect(await request(`/api/posters/${series.id}`), 404);
  for (const item of series.media.flatMap((media) => media.subtitles)) await expect(await request(`/api/subtitles/${item.id}`), 404);
  await expect(await json('/api/progress', { mediaId: episode1, positionSeconds: 1, durationSeconds: 100 }), 404);
  await expect(await json(`/api/processing/${jobId}`, { action: 'restart', runId, newRunId: randomUUID() }, 'PATCH'), 404);
  for (const id of [episode1, episode2, variant, pendingUpload]) assert.equal(db.prepare('SELECT id FROM uploads WHERE id = ?').get(id), undefined);
  assert.equal(db.prepare('SELECT id FROM processing_jobs WHERE title_id = ?').get(series.id), undefined);
  assert.equal(db.prepare('SELECT media_id FROM progress WHERE media_id = ?').get(episode1), undefined);
  assert.equal(db.prepare('SELECT id FROM subtitles WHERE media_id = ?').get(episode1), undefined);
  assert.equal(db.prepare('SELECT id FROM media_variants WHERE media_id = ?').get(episode1), undefined);
  assert.equal((await list(accounts[1])).length, 1);
  await expect(await request(`/api/media/${otherVideo}`, {}, accounts[1]), 200);

  // Simulate a durable deletion marker (e.g. the prior request lost its R2 connection).
  const stamp = Math.max(Date.now(), otherFilm.updatedAt + 1);
  db.prepare('UPDATE titles SET deleting_at = ?, updated_at = ? WHERE id = ? AND owner_id = ?').run(stamp, stamp, otherFilm.id, accounts[1].id);
  const retry = (await list(accounts[1]))[0];
  assert.equal(retry.deleting, true); assert.equal(retry.posterUrl, null);
  const catalog = (await (await expect(await request('/api/catalog'), 200)).json()).titles;
  assert.equal(catalog.some((title) => title.id === otherFilm.id), false);
  await expect(await request(`/api/library/${otherFilm.id}`, {}, accounts[1]), 404);
  await expect(await request(`/api/media/${otherVideo}`), 404);
  await expect(await request(`/api/posters/${otherFilm.id}`), 404);
  await expect(await json(`/api/media/${otherVideo}/qualities`, { uploadId: randomUUID(), width: 854, height: 480, durationSeconds: 100 }, 'POST', accounts[1]), 404);
  await expect(await request(`/api/library/${otherFilm.id}`, { method: 'PATCH', body: new FormData() }, accounts[1]), 404);
  await expect(await remove(otherFilm, accounts[1]), 200); // Retry accepts original confirmation.
  assert.deepEqual(await list(accounts[1]), []);
  const final = await usage();
  assert.equal(final.usedBytes, baseline.usedBytes, 'Every video, old cover and subtitle was physically removed from R2.');
  assert.equal(final.objectCount, baseline.objectCount);
  console.log('PASS: profile owner list, auth/CSRF, stale confirmation, whole-series and quality deletion, processing lock, safe retry, shared progress cleanup, exact R2 bytes restored.');
} finally {
  if (db) {
    for (const account of accounts) {
      // Exact fixture owners only; never touch pre-existing accounts or titles.
      const remaining = db.prepare('SELECT id, name, updated_at AS updatedAt FROM titles WHERE owner_id = ?').all(account.id);
      for (const title of remaining) {
        db.prepare("UPDATE processing_jobs SET state = 'cancelled' WHERE title_id = ? AND user_id = ?").run(title.id, account.id);
        await expect(await remove(title, account), 200);
      }
      for (const upload of uploads.filter((item) => item.account.id === account.id)) {
        const row = db.prepare('SELECT state FROM uploads WHERE id = ? AND user_id = ?').get(upload.id, account.id);
        if (row?.state === 'ready') await expect(await request(`/api/uploads/${upload.id}`, { method: 'DELETE' }, account), 200);
      }
      for (const scope of ['storage-usage', 'upload-init', 'delete-title', 'processing-create', 'processing-update']) db.prepare('DELETE FROM request_limits WHERE bucket_key = ?').run(createHash('sha256').update(`${scope}:${account.id}`).digest('hex'));
      db.prepare('DELETE FROM sessions WHERE token_hash = ? AND user_id = ?').run(account.hash, account.id);
      for (const table of ['activity_events', 'daily_activity', 'user_activity']) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(account.id);
      db.prepare('DELETE FROM users WHERE id = ? AND email = ?').run(account.id, `profile-${account.id}@renflix.test`);
    }
    db.close();
  }
}
