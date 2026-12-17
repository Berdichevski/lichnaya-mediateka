import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

// Local D1/R2 only. Never change production accounts or use real passwords.
const origin = 'http://localhost:3000';
const config = await readFile(new URL('../.env', import.meta.url), 'utf8');
const adminId = config.match(/^RENFLIX_ADMIN_USER_ID=(.+)$/m)?.[1].trim();
assert.ok(adminId, 'Configure the confirmed local administrator ID first.');
const adminEmail = config.match(/^RENFLIX_ADMIN_EMAIL=(.+)$/m)?.[1].trim().toLowerCase();
assert.ok(adminEmail, 'Configure the confirmed local administrator email first.');
const account = (id = randomUUID(), existing = false) => {
  const token = randomBytes(32).toString('base64url');
  return { id, existing, email: `admin-test-${id}@renflix.test`, hash: createHash('sha256').update(token).digest('base64url'), cookie: `renflix_session=${token}` };
};
const admin = account(adminId, true); const owner = account(); const viewer = account();
const accounts = [admin, owner, viewer];
const titleIds = new Set(); const uploadIds = []; const extraUsers = [];
const request = (path, init = {}, who = admin) => fetch(origin + path, { ...init, redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: { Origin: origin, ...(who ? { Cookie: who.cookie } : {}), ...init.headers } });
const json = (path, body, method = 'POST', who = admin, extraHeaders = {}) => request(path, { method, headers: { 'Content-Type': 'application/json', ...extraHeaders }, body: JSON.stringify(body) }, who);
async function expect(response, status) { assert.equal(response.status, status, `${new URL(response.url).pathname}: ${await response.clone().text()}`); return response; }
async function data(path, who = admin) { const response = await expect(await request(path, {}, who), 200); return response.json(); }
async function upload(size, who) {
  const { id } = await (await expect(await json('/api/uploads', { name: 'admin-fixture.mp4', size }, 'POST', who), 200)).json();
  uploadIds.push({ id, who });
  await expect(await request(`/api/uploads/${id}?part=1`, { method: 'PUT', body: new Uint8Array(size).fill(42) }, who), 200);
  await expect(await request(`/api/uploads/${id}`, { method: 'POST' }, who), 200);
  return id;
}
const coverBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9xkAAAAASUVORK5CYII=', 'base64');
async function createTitle(kind, who = owner) {
  const mediaId = await upload(171, who);
  const form = new FormData(); form.set('name', 'Admin fixture ' + randomUUID()); form.set('kind', kind); form.set('season', '1');
  form.set('poster', new File([coverBytes], 'fixture.png', { type: 'image/png' })); form.append('videoUploadIds', mediaId);
  const { titleId } = await (await expect(await request('/api/library', { method: 'POST', body: form }, who), 200)).json();
  titleIds.add(titleId);
  return (await data(`/api/library/${titleId}`)).title;
}
const remove = (title, who = admin) => json(`/api/library/${title.id}`, { updatedAt: title.updatedAt, confirmedName: title.name, isAdmin: true }, 'DELETE', who);
const editForm = (title) => {
  const form = new FormData(); form.set('name', title.name + ' edited'); form.set('kind', title.kind); form.set('updatedAt', String(title.updatedAt));
  form.set('episodes', JSON.stringify(title.media.map((m) => ({ id: m.id, seasonNumber: m.seasonNumber, episodeNumber: m.episodeNumber, episodeTitle: m.episodeTitle }))));
  return form;
};
async function createJob(title, season, who = admin) {
  const jobId = randomUUID(); const runId = randomUUID(); const form = new FormData();
  form.set('jobId', jobId); form.set('runId', runId); form.set('titleId', title.id); form.set('updatedAt', String(title.updatedAt));
  form.set('files', JSON.stringify([{ name: 'background.mp4', size: 121, seasonNumber: season, episodeNumber: 1, episodeTitle: 'Admin background' }]));
  form.set('subtitles:0', new File(['1\n00:00:00,000 --> 00:00:01,000\nAdmin fixture\n'], 'fixture.ru.srt'));
  await expect(await request('/api/processing', { method: 'POST', body: form }, who), 200);
  return { jobId, runId };
}

let db;
try {
  await expect(await request('/api/admin/overview', {}, null), 401);
  await expect(await request('/api/admin/overview'), 401); // Initialize local schema only.
  const folder = join(process.cwd(), '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
  for (const file of await readdir(folder)) {
    if (!file.endsWith('.sqlite')) continue;
    const candidate = new DatabaseSync(join(folder, file)); candidate.exec('PRAGMA busy_timeout = 5000');
    if (candidate.prepare("SELECT name FROM sqlite_master WHERE name='users'").get()) { db = candidate; break; }
    candidate.close();
  }
  assert.ok(db);
  assert.equal(db.prepare('SELECT email FROM users WHERE id = ?').get(admin.id)?.email, adminEmail);
  for (const who of accounts) {
    if (!who.existing) db.prepare('INSERT INTO users (id,email,display_name,password_hash,created_at) VALUES (?,?,?,?,?)').run(who.id, who.email, 'Admin test fixture', 'local-test-no-password', Date.now());
    db.prepare('INSERT INTO sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)').run(who.hash, who.id, Date.now() + 600_000, Date.now());
  }
  assert.equal((await data('/api/auth/me')).user.isAdmin, true);
  assert.equal((await data('/api/auth/me', viewer)).user.isAdmin, false);
  for (const who of [owner, viewer]) {
    await expect(await request('/admin', {}, who), 404);
    await expect(await request('/api/admin/overview', { headers: { 'X-Admin': 'true', 'oai-authenticated-user-email': adminEmail } }, who), 403);
    await expect(await request(`/api/admin/users/${owner.id}`, {}, who), 403);
    await expect(await json(`/api/admin/processing/${randomUUID()}/cancel`, { confirm: true, isAdmin: true }, 'POST', who), 403);
    const html = await (await expect(await request('/profile', {}, who), 200)).text();
    assert.equal(html.includes('href="/admin"'), false);
  }
  const adminPage = await expect(await request('/admin'), 200);
  assert.match(adminPage.headers.get('cache-control'), /no-store/);
  assert.ok((await adminPage.text()).includes('Все пользователи'));
  assert.ok((await (await expect(await request('/profile'), 200)).text()).includes('href="/admin"'));
  await expect(await request('/api/admin/overview?userPage=-1'), 400);
  const response = await expect(await request('/api/admin/overview'), 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const initial = (await response.json()).overview;
  assert.ok(initial.summary.users >= 3); assert.equal(initial.daily.length, 14);
  const sensitive = /password_hash|token_hash|renflix_session|multipart_id|file_key/;
  assert.equal(sensitive.test(JSON.stringify(initial)), false);

  // Pagination and search cover all users, not just the first batch.
  const group = randomUUID();
  for (let i = 0; i < 51; i++) {
    const id = randomUUID(); extraUsers.push(id);
    db.prepare('INSERT INTO users (id,email,display_name,password_hash,created_at) VALUES (?,?,?,?,?)').run(id, `page-${group}-${i}@renflix.test`, 'Pagination fixture', 'local-test-no-password', Date.now());
  }
  const page1 = (await data(`/api/admin/overview?query=${group}`)).overview;
  const page2 = (await data(`/api/admin/overview?query=${group}&userPage=1`)).overview;
  assert.equal(page1.users.length, 50); assert.equal(page1.usersHasMore, true); assert.equal(page2.users.length, 1);
  assert.equal(new Set([...page1.users, ...page2.users].map((u) => u.id)).size, 51);
  for (const id of extraUsers) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  extraUsers.length = 0;

  const beforeBytes = (await data('/api/storage')).storage.usedBytes;
  let title = await createTitle('series');
  const mediaId = title.media[0].id;
  assert.equal(title.canEdit, true);
  assert.equal((await data(`/api/library/${title.id}`, owner)).title.canEdit, true);
  await expect(await request(`/studio/${title.id}`), 200);
  await expect(await request(`/studio/${title.id}`, {}, viewer), 404);
  const spoof = editForm(title); spoof.set('isAdmin', 'true'); spoof.set('owner_id', viewer.id);
  await expect(await request(`/api/library/${title.id}`, { method: 'PATCH', body: spoof }, viewer), 403);
  await expect(await remove(title, viewer), 403);
  const edit = editForm(title); edit.set('poster', new File([coverBytes], 'new.png', { type: 'image/png' }));
  await expect(await request(`/api/library/${title.id}`, { method: 'PATCH', body: edit }), 200);
  assert.equal(db.prepare('SELECT owner_id FROM titles WHERE id = ?').get(title.id).owner_id, owner.id);
  const stale = title; title = (await data(`/api/library/${title.id}`)).title;
  await expect(await remove(stale), 409);
  const profiles = (await data('/api/profile/library')).titles;
  assert.ok(profiles.some((t) => t.id === title.id && t.ownerEmail === owner.email));
  assert.equal((await data('/api/profile/library', viewer)).titles.some((t) => t.id === title.id), false);

  const qualityId = await upload(93, admin);
  await expect(await json(`/api/media/${mediaId}/qualities`, { uploadId: qualityId, height: 480, width: 854, durationSeconds: 100 }), 200);
  const newEpisode = await upload(111, admin); const episodes = new FormData();
  episodes.set('updatedAt', String(title.updatedAt)); episodes.set('episodes', JSON.stringify([{ uploadId: newEpisode, seasonNumber: 2, episodeNumber: 1, episodeTitle: 'Admin addition' }]));
  await expect(await request(`/api/library/${title.id}/episodes`, { method: 'POST', body: episodes }), 200);
  title = (await data(`/api/library/${title.id}`)).title;
  const job = await createJob(title, 3);
  assert.ok((await data('/api/processing')).jobs.some((j) => j.id === job.jobId));
  await expect(await request(`/api/processing/${job.jobId}`, {}, owner), 404);
  const backgroundVideo = await upload(121, admin);
  await expect(await json(`/api/processing/${job.jobId}`, { action: 'file', runId: job.runId, index: 0, uploadId: backgroundVideo }, 'PATCH'), 200);
  await expect(await json(`/api/processing/${job.jobId}/complete`, { runId: job.runId }), 200);
  title = (await data(`/api/library/${title.id}`)).title;
  assert.equal(title.media.length, 3);
  assert.equal(db.prepare('SELECT owner_id FROM titles WHERE id = ?').get(title.id).owner_id, owner.id);

  for (const who of [owner, viewer]) await expect(await json('/api/progress', { mediaId, positionSeconds: 42, durationSeconds: 100 }, 'POST', who), 200);
  await expect(await json('/api/activity', { surface: 'watch', event: 'play', mediaId, userId: admin.id, isAdmin: true }, 'POST', viewer), 200);
  await expect(await json('/api/activity', { surface: 'watch', event: 'play', mediaId }, 'POST', viewer), 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity_events WHERE user_id = ? AND kind='play' AND title_id = ?").get(viewer.id, title.id).n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity_events WHERE user_id = ? AND kind='play' AND title_id = ?").get(admin.id, title.id).n, 0);
  await expect(await json('/api/activity', { surface: 'admin', isAdmin: true }, 'POST', viewer), 403);
  await expect(await json('/api/activity', { surface: 'catalog', event: 'delete' }, 'POST', viewer), 400);
  const detail = (await data(`/api/admin/users/${viewer.id}`)).detail;
  assert.equal(detail.progress[0].positionSeconds, 42); assert.equal(sensitive.test(JSON.stringify(detail)), false);
  const overview = (await data('/api/admin/overview')).overview;
  assert.ok(overview.summary.active24h >= 1);
  assert.ok(overview.popular.some((p) => p.id === title.id && p.viewers === 2));
  assert.ok(overview.users.some((u) => u.id === viewer.id && u.startedVideos === 1 && u.surface === 'watch'));

  const ownersJob = await createJob(title, 4, owner);
  const pendingVideo = await upload(133, owner);
  await expect(await json(`/api/processing/${ownersJob.jobId}`, { action: 'file', runId: ownersJob.runId, index: 0, uploadId: pendingVideo }, 'PATCH', owner), 200);
  await expect(await remove(title), 409);
  await expect(await json(`/api/admin/processing/${ownersJob.jobId}/cancel`, { confirm: true }, 'POST', admin, { Origin: 'https://evil.example' }), 403);
  await expect(await json(`/api/admin/processing/${ownersJob.jobId}/cancel`, { confirm: true }), 200);
  await expect(await remove(title), 200);
  assert.equal(db.prepare('SELECT id FROM titles WHERE id = ?').get(title.id), undefined);
  for (const id of [mediaId, qualityId, newEpisode, backgroundVideo, pendingVideo]) assert.equal(db.prepare('SELECT id FROM uploads WHERE id = ?').get(id), undefined);
  assert.equal(db.prepare('SELECT media_id FROM progress WHERE media_id = ?').get(mediaId), undefined);
  assert.ok(db.prepare("SELECT id FROM activity_events WHERE user_id = ? AND kind='delete' AND title_id = ?").get(admin.id, title.id));
  assert.equal((await data('/api/storage')).storage.usedBytes, beforeBytes, 'Admin deletion frees files contributed by every uploader.');

  const ownerless = await createTitle('film');
  db.prepare('UPDATE titles SET owner_id = NULL WHERE id = ?').run(ownerless.id);
  const legacy = (await data(`/api/library/${ownerless.id}`)).title;
  assert.equal(legacy.canEdit, true);
  await expect(await request(`/api/library/${ownerless.id}`, {}, owner), 403);
  await expect(await remove(legacy), 200);
  assert.equal((await data('/api/storage')).storage.usedBytes, beforeBytes);
  console.log('PASS: sole pinned admin, private pages/API, spoofing denied, paginated users, view analytics, all-title editing with preserved ownership, cross-owner uploads and deletion, cancellation, exact R2 cleanup.');
} finally {
  if (db) {
    for (const id of titleIds) {
      const title = db.prepare('SELECT id,name,updated_at AS updatedAt FROM titles WHERE id = ?').get(id);
      if (title) {
        db.prepare("UPDATE processing_jobs SET state='cancelled' WHERE title_id = ?").run(id);
        await expect(await remove(title), 200);
      }
      db.prepare('DELETE FROM activity_events WHERE title_id = ?').run(id);
    }
    for (const { id, who } of uploadIds) if (db.prepare('SELECT state FROM uploads WHERE id = ? AND user_id = ?').get(id, who.id)?.state === 'ready') await expect(await request(`/api/uploads/${id}`, { method: 'DELETE' }, who), 200);
    for (const who of accounts) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ? AND user_id = ?').run(who.hash, who.id);
      if (!who.existing) {
        for (const table of ['activity_events', 'daily_activity', 'user_activity']) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(who.id);
        db.prepare('DELETE FROM users WHERE id = ? AND email = ?').run(who.id, who.email);
        for (const scope of ['activity', 'upload-init', 'processing-create', 'processing-update', 'delete-title']) db.prepare('DELETE FROM request_limits WHERE bucket_key = ?').run(createHash('sha256').update(`${scope}:${who.id}`).digest('hex'));
      }
    }
    for (const id of extraUsers) db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.close();
  }
}
