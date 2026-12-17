import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

// Deliberately local-only. These tests never create accounts or films on the live site.
const origin = 'http://localhost:3000';
const inviteCode = process.env.RENFLIX_TEST_INVITE_CODE;
assert.ok(inviteCode, 'Set RENFLIX_TEST_INVITE_CODE to run local registration fixtures.');
const marker = randomUUID();
const address = `2001:db8:${marker.slice(0, 4)}:${marker.slice(4, 8)}::8`;
const accounts = [];
let createdTitle;
const sessions = [];
const request = (path, init = {}, account = accounts[0]) => fetch(origin + path, { ...init, headers: { 'CF-Connecting-IP': address, ...(account ? { Cookie: account.cookie } : {}), ...init.headers } });
async function json(path, body, account) {
  return request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, account);
}
async function expect(response, status) {
  assert.equal(response.status, status, `${response.url}: ${await response.clone().text()}`);
  return response;
}

try {
  await expect(await request('/api/uploads', { method: 'POST' }), 401);
  for (let index = 0; index < 2; index += 1) {
    const response = await expect(await json('/api/auth/register', { email: `upload-${marker}-${index}@renflix.test`, password: randomUUID(), displayName: 'Upload API test', inviteCode }), 201);
    const { user } = await response.json();
    accounts.push({ userId: user.userId, cookie: response.headers.get('set-cookie').split(';')[0] });
  }
  await expect(await json('/api/uploads', { name: 'raw.avi', size: 1000 }), 400);
  const bytes = new Uint8Array(8 * 1024 ** 2 + 173).fill(42);
  const session = await (await expect(await json('/api/uploads', { name: 'fixture.mp4', size: bytes.length }), 200)).json();
  sessions.push(session.id);
  await expect(await request(`/api/uploads/${session.id}`, { method: 'POST' }, accounts[1]), 404);
  await expect(await request(`/api/uploads/${session.id}`, { method: 'POST' }), 400);
  await expect(await request(`/api/uploads/${session.id}?part=2`, { method: 'PUT', body: bytes.slice(session.chunkSize) }), 409);
  await expect(await request(`/api/uploads/${session.id}?part=1`, { method: 'PUT', body: bytes.slice(0, 5) }), 400);
  for (let part = 1, offset = 0; offset < bytes.length; offset += session.chunkSize, part += 1) {
    const body = bytes.slice(offset, offset + session.chunkSize);
    await expect(await request(`/api/uploads/${session.id}?part=${part}`, { method: 'PUT', body }), 200);
    await expect(await request(`/api/uploads/${session.id}?part=${part}`, { method: 'PUT', body }), 200);
  }
  let catalog = await (await expect(await request('/api/catalog'), 200)).json();
  assert.equal(catalog.titles.some((title) => title.media.some((file) => file.id === session.id)), false);
  await expect(await request(`/api/uploads/${session.id}`, { method: 'POST' }), 200);
  await expect(await request(`/api/uploads/${session.id}`, { method: 'POST' }), 200);
  const form = new FormData();
  const coverBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9xkAAAAASUVORK5CYII=', 'base64');
  form.set('poster', new File([coverBytes], 'cover.png', { type: 'image/png' }));
  form.set('owner_id', accounts[1].userId); // This untrusted field must be ignored.
  form.set('name', `Upload API fixture ${marker}`); form.set('kind', 'series'); form.set('season', '2'); form.set('episodeTitles', 'Проверка'); form.append('videoUploadIds', session.id);
  form.append('subtitles', new File(['1\n00:00:00,000 --> 00:00:01,000\nTest\n'], 'fixture.ru.srt'));
  const saved = await (await expect(await request('/api/library', { method: 'POST', body: form }), 200)).json();
  createdTitle = saved.titleId;
  await expect(await request('/api/library', { method: 'POST', body: form }), 409);
  await expect(await request(`/api/uploads/${session.id}`, { method: 'DELETE' }), 409);
  catalog = await (await request('/api/catalog', {}, accounts[1])).json();
  const title = catalog.titles.find((item) => item.id === createdTitle);
  assert.ok(title); assert.equal(title.media[0].seasonNumber, 2); assert.equal(title.media[0].subtitles.length, 1);
  assert.equal(title.canEdit, false);
  const authorTitle = (await (await expect(await request(`/api/library/${createdTitle}`), 200)).json()).title;
  assert.equal(authorTitle.canEdit, true);
  await expect(await request(`/api/library/${createdTitle}`, {}, accounts[1]), 403);
  await expect(await request(`/api/library/${createdTitle}`, { method: 'PATCH', body: new FormData() }, accounts[1]), 403);
  await expect(await fetch(origin + `/api/posters/${createdTitle}`), 401);
  const firstPoster = await expect(await request(authorTitle.posterUrl, {}, accounts[1]), 200);
  assert.equal(firstPoster.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await firstPoster.arrayBuffer()), coverBytes);
  assert.equal((await expect(await request(authorTitle.posterUrl, { method: 'HEAD' }), 200)).headers.get('content-length'), String(coverBytes.length));
  const range = await expect(await request(`/api/media/${session.id}`, { headers: { Range: 'bytes=0-1' } }), 206);
  assert.equal(range.headers.get('content-range'), `bytes 0-1/${bytes.length}`);
  assert.deepEqual(new Uint8Array(await range.arrayBuffer()), bytes.slice(0, 2));
  const suffix = await expect(await request(`/api/media/${session.id}`, { headers: { Range: 'bytes=-7' } }, accounts[1]), 206);
  assert.deepEqual(new Uint8Array(await suffix.arrayBuffer()), bytes.slice(-7));
  await expect(await request(`/api/media/${session.id}`, { headers: { Range: 'bytes=999999999-' } }), 416);
  const head = await expect(await request(`/api/media/${session.id}`, { method: 'HEAD' }), 200);
  assert.equal(head.headers.get('content-length'), String(bytes.length));
  await expect(await json('/api/progress', { mediaId: session.id, userId: accounts[1].userId, positionSeconds: 42, durationSeconds: 100 }), 200);
  const own = await (await request(`/api/progress?mediaId=${session.id}`)).json();
  const other = await (await request(`/api/progress?mediaId=${session.id}`, {}, accounts[1])).json();
  assert.equal(own.progress[session.id].positionSeconds, 42); assert.equal(other.progress[session.id], undefined);

  const editForm = (version, titleName, episodeName = 'Изменённая серия') => {
    const edit = new FormData();
    edit.set('name', titleName); edit.set('kind', 'series'); edit.set('year', '2025'); edit.set('rating', '9.1'); edit.set('genre', 'Драма'); edit.set('description', 'Новое описание'); edit.set('sourceUrl', 'https://www.kinopoisk.ru/series/123/');
    edit.set('updatedAt', String(version));
    edit.set('episodes', JSON.stringify([{ id: session.id, seasonNumber: 3, episodeNumber: 7, episodeTitle: episodeName }]));
    return edit;
  };
  await expect(await request(`/api/library/${createdTitle}`, { method: 'PATCH', headers: { Origin: 'https://evil.example' }, body: editForm(authorTitle.updatedAt, 'No') }), 403);
  const invalid = editForm(authorTitle.updatedAt, 'Invalid cover'); invalid.set('poster', new File(['<svg onload="alert(1)"/>'], 'fake.png', { type: 'image/png' }));
  await expect(await request(`/api/library/${createdTitle}`, { method: 'PATCH', body: invalid }), 400);
  const changed = editForm(authorTitle.updatedAt, `Edited fixture ${marker}`);
  changed.set('poster', new File([coverBytes], 'replacement.png', { type: 'image/png' }));
  const change = await (await expect(await request(`/api/library/${createdTitle}`, { method: 'PATCH', body: changed }), 200)).json();
  assert.notEqual(change.posterUrl, authorTitle.posterUrl);
  await expect(await request(change.posterUrl, {}, accounts[1]), 200);
  await expect(await request(`/api/library/${createdTitle}`, { method: 'PATCH', body: changed }), 409);
  const updated = (await (await request(`/api/library/${createdTitle}`)).json()).title;
  assert.equal(updated.name, `Edited fixture ${marker}`); assert.equal(updated.media[0].seasonNumber, 3); assert.equal(updated.media[0].episodeNumber, 7); assert.equal(updated.rating, 9.1);
  assert.equal((await (await request(`/api/progress?mediaId=${session.id}`)).json()).progress[session.id].positionSeconds, 42);
  const competing = await Promise.all(['A', 'B'].map((name) => request(`/api/library/${createdTitle}`, { method: 'PATCH', body: editForm(updated.updatedAt, name, `Episode ${name}`) })));
  assert.deepEqual(competing.map((response) => response.status).sort(), [200, 409]);
  const winner = (await (await request(`/api/library/${createdTitle}`)).json()).title;
  assert.equal(winner.media[0].episodeTitle, `Episode ${winner.name}`);

  const variantBytes = new Uint8Array(1280).fill(77);
  const variant = await (await expect(await json('/api/uploads', { name: 'quality.mp4', size: variantBytes.length }), 200)).json();
  sessions.push(variant.id);
  await expect(await request(`/api/uploads/${variant.id}?part=1`, { method: 'PUT', body: variantBytes }), 200);
  await expect(await request(`/api/uploads/${variant.id}`, { method: 'POST' }), 200);
  const qualityBody = { uploadId: variant.id, width: 854, height: 480, durationSeconds: 100 };
  await expect(await json(`/api/media/${session.id}/qualities`, qualityBody, accounts[1]), 403);
  const added = await (await expect(await json(`/api/media/${session.id}/qualities`, qualityBody), 200)).json();
  assert.equal(added.qualities[0].height, 480);
  await expect(await json(`/api/media/${session.id}/qualities`, qualityBody), 200);
  await expect(await request(`/api/uploads/${variant.id}`, { method: 'DELETE' }), 409);
  const variantRange = await expect(await request(`/api/media/${session.id}?quality=${variant.id}`, { headers: { Range: 'bytes=0-1' } }, accounts[1]), 206);
  assert.deepEqual(new Uint8Array(await variantRange.arrayBuffer()), variantBytes.slice(0, 2));
  assert.equal(variantRange.headers.get('content-range'), `bytes 0-1/${variantBytes.length}`);
  const variantHead = await expect(await request(`/api/media/${session.id}?quality=${variant.id}`, { method: 'HEAD' }, accounts[1]), 200);
  assert.equal(variantHead.headers.get('content-length'), String(variantBytes.length));
  await expect(await request(`/api/media/${session.id}?quality=${randomUUID()}`), 404);
  await expect(await fetch(origin + `/api/media/${session.id}?quality=${variant.id}`), 401);
  await expect(await fetch(origin + `/api/media/${session.id}/qualities`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(qualityBody) }), 401);
  const editor = await expect(await request(`/studio/${createdTitle}`), 200);
  assert.match(editor.headers.get('cache-control'), /\bno-store\b/);
  assert.ok((await editor.text()).includes('Сохранить изменения'));
  await expect(await request(`/studio/${createdTitle}`, {}, accounts[1]), 404);
  const player = await expect(await request(`/watch/${session.id}`, {}, accounts[1]), 200);
  const playerHtml = (await player.text()).replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(playerHtml.includes('Качество видео')); assert.ok(playerHtml.includes('480p'));
  assert.equal(playerHtml.includes('watch-edit-link'), false);
  const removed = editForm(winner.updatedAt, winner.name); removed.set('removePoster', 'true');
  await expect(await request(`/api/library/${createdTitle}`, { method: 'PATCH', body: removed }), 200);
  await expect(await request(`/api/posters/${createdTitle}`), 404);
  const cancel = await (await json('/api/uploads', { name: 'cancel.mp4', size: 100 })).json();
  sessions.push(cancel.id);
  await expect(await request(`/api/uploads/${cancel.id}`, { method: 'DELETE' }), 200);
  await expect(await request(`/api/uploads/${cancel.id}`, { method: 'POST' }), 404);
  const manifest = await (await fetch(origin + '/video-codecs/0.12.10/manifest.json')).json();
  assert.ok(manifest.chunks.every((chunk) => chunk.bytes <= 8 * 1024 ** 2));
  for (const path of ['worker.js', 'const.js', 'errors.js', 'ffmpeg-core.js']) await expect(await fetch(origin + '/video-codecs/0.12.10/' + path), 200);
  console.log('PASS: uploads; author-only editor/API; cover upload/display/replacement; concurrent edits; quality variants and authenticated ranges; shared playback and private progress.');
} finally {
  // Remove only fixtures created in this run from the local test database.
  const folder = join(process.cwd(), '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
  for (const file of await readdir(folder)) {
    if (!file.endsWith('.sqlite')) continue;
    const db = new DatabaseSync(join(folder, file));
    try {
      if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='uploads'").get()) continue;
      db.exec('PRAGMA busy_timeout = 5000');
      for (const account of accounts) {
        db.prepare("UPDATE uploads SET state = 'ready', release_id = NULL WHERE user_id = ?").run(account.userId);
        for (const id of sessions) await request(`/api/uploads/${id}`, { method: 'DELETE' }, account);
        db.prepare('DELETE FROM progress WHERE user_id = ?').run(account.userId);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(account.userId);
        db.prepare('DELETE FROM users WHERE id = ?').run(account.userId);
      }
      if (createdTitle) {
        db.prepare('DELETE FROM media_variants WHERE media_id IN (SELECT id FROM media WHERE title_id = ?)').run(createdTitle);
        db.prepare('DELETE FROM subtitles WHERE media_id IN (SELECT id FROM media WHERE title_id = ?)').run(createdTitle);
        db.prepare('DELETE FROM media WHERE title_id = ?').run(createdTitle);
        db.prepare('DELETE FROM titles WHERE id = ?').run(createdTitle);
      }
      db.prepare('DELETE FROM registration_attempts WHERE bucket_key = ?').run(createHash('sha256').update(`registration:${address}`).digest('hex'));
      for (const account of accounts) db.prepare('DELETE FROM request_limits WHERE bucket_key = ?').run(createHash('sha256').update(`upload-init:${account.userId}`).digest('hex'));
    } finally { db.close(); }
  }
}
