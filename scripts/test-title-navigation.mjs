import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

// Local fixtures only: never create test accounts or edit the published library.
const origin = 'http://localhost:3000';
const inviteCode = process.env.RENFLIX_TEST_INVITE_CODE;
assert.ok(inviteCode, 'Set RENFLIX_TEST_INVITE_CODE for local fixtures.');
const marker = randomUUID();
const address = `2001:db8:${marker.slice(0, 4)}:${marker.slice(4, 8)}::9`;
const accounts = [];
const seriesId = randomUUID();
const filmId = randomUUID();
const episodes = Array.from({ length: 8 }, (_, index) => ({ id: randomUUID(), season: index < 6 ? 1 : 2, number: index < 6 ? index + 1 : index - 5 }));
const filmMediaId = randomUUID();
const seriesName = `Сериал ${marker}`;
const filmName = `Фильм ${marker}`;
let db;
const request = (path, account = accounts[0], init = {}) => fetch(origin + path, { ...init, redirect: 'manual', headers: { 'CF-Connecting-IP': address, ...(account ? { Cookie: account.cookie } : {}), ...init.headers } });
const html = async (path, account = accounts[0], status = 200) => {
  const response = await request(path, account);
  assert.equal(response.status, status, `${path}: ${response.status}`);
  if (status === 200) assert.match(response.headers.get('cache-control'), /\bno-store\b/);
  return (await response.text()).replace(/<!--[\s\S]*?-->/g, '');
};

try {
  for (let index = 0; index < 2; index += 1) {
    const displayName = ['Анна', 'michael'][index];
    const response = await request('/api/auth/register', null, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `navigation-${marker}-${index}@renflix.test`, password: randomUUID(), displayName, inviteCode }) });
    assert.equal(response.status, 201);
    const { user } = await response.json();
    accounts.push({ userId: user.userId, displayName, cookie: response.headers.get('set-cookie').split(';')[0] });
  }
  const directory = join(process.cwd(), '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
  for (const file of await readdir(directory)) {
    if (!file.endsWith('.sqlite')) continue;
    const candidate = new DatabaseSync(join(directory, file));
    if (candidate.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get() && candidate.prepare('SELECT id FROM users WHERE id = ?').get(accounts[0].userId)) { db = candidate; break; }
    candidate.close();
  }
  assert.ok(db, 'Find the exact local fixture database.');
  db.exec('PRAGMA busy_timeout = 5000');
  for (const [id, name, kind, poster] of [[seriesId, seriesName, 'series', `posters/fixture-${marker}.png`], [filmId, filmName, 'film', null]]) {
    db.prepare('INSERT INTO titles (id, name, kind, description, year, genre, rating, poster_key, created_at, updated_at, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, kind, `Описание ${name}`, 2025, 'Драма', 8.5, poster, Date.now(), Date.now(), accounts[0].userId);
  }
  for (const item of episodes) db.prepare('INSERT INTO media (id, title_id, season_number, episode_number, episode_title, file_key, file_name, content_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(item.id, seriesId, item.season, item.number, `Эпизод ${item.season}-${item.number}`, `fixtures/${marker}/${item.id}`, 'fixture.mp4', 'video/mp4', 100, Date.now());
  db.prepare('INSERT INTO media (id, title_id, file_key, file_name, content_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(filmMediaId, filmId, `fixtures/${marker}/film`, 'film.mp4', 'video/mp4', 100, Date.now());
  db.prepare('INSERT INTO progress (user_id, media_id, position_seconds, duration_seconds, updated_at) VALUES (?, ?, ?, ?, ?)').run(accounts[0].userId, episodes[1].id, 60, 120, Date.now());
  db.prepare('INSERT INTO progress (user_id, media_id, position_seconds, duration_seconds, updated_at) VALUES (?, ?, ?, ?, ?)').run(accounts[1].userId, episodes[6].id, 120, 120, Date.now());

  const root = await html('/');
  for (const [index, account] of accounts.entries()) {
    const accountRoot = index === 0 ? root : await html('/', account);
    const initial = ['А', 'M'][index];
    assert.match(accountRoot, new RegExp(`<a class="avatar"[^>]*>${initial}</a>`), 'The header shows the current account initial.');
    assert.ok(accountRoot.includes(`aria-label="Профиль: ${account.displayName}"`));
    assert.ok((await html('/profile', account)).includes(`<div class="profile-avatar">${initial}</div>`), 'Header and profile initials match.');
  }
  for (const id of [seriesId, filmId]) assert.equal(root.split(`data-title-id="${id}"`).length - 1, 1, 'Exactly one catalog card per title.');
  assert.equal(root.includes('data-media-id='), false, 'No episode grid on the homepage.');
  assert.ok(root.includes(`href="/title/${seriesId}"`));
  assert.ok(root.includes(`href="/title/${filmId}"`));
  assert.ok(root.includes('2 сезона · 8 серий'));

  const authorSeries = await html(`/title/${seriesId}`);
  const viewerSeries = await html(`/title/${seriesId}`, accounts[1]);
  assert.ok(authorSeries.includes(`class="primary-button" href="/watch/${episodes[1].id}"`));
  assert.ok(viewerSeries.includes(`class="primary-button" href="/watch/${episodes[7].id}"`));
  assert.ok(authorSeries.includes('aria-label="Сезон"'));
  assert.ok(authorSeries.includes('Сезон 2'));
  assert.equal(authorSeries.split('data-media-id=').length - 1, 6);
  assert.equal(viewerSeries.split('data-media-id=').length - 1, 2);
  assert.ok(authorSeries.includes('1 мин осталось'));
  assert.ok(viewerSeries.includes('Просмотрено'));
  assert.ok(authorSeries.includes(`href="/studio/${seriesId}"`));
  assert.equal(viewerSeries.includes(`href="/studio/${seriesId}"`), false);
  assert.equal((await request(`/api/library/${seriesId}`, accounts[1])).status, 403);
  await html(`/studio/${seriesId}`, accounts[1], 404);

  const film = await html(`/title/${filmId}`, accounts[1]);
  assert.ok(film.includes(`class="primary-button" href="/watch/${filmMediaId}"`));
  assert.equal(film.includes('aria-label="Сезон"'), false);
  for (const [body, name] of [[authorSeries, seriesName], [film, filmName]]) {
    assert.ok(body.includes(`<title>${name} — RenFlix</title>`));
    assert.ok(body.includes(`property="og:title" content="${name} — RenFlix"`));
    assert.ok(body.includes(`name="twitter:description" content="Описание ${name}"`));
  }
  assert.ok(authorSeries.includes(`property="og:image" content="${origin}/api/posters/${seriesId}?v=`));
  assert.equal(film.includes('property="og:image"'), false);
  const player = await html(`/watch/${episodes[0].id}`, accounts[1]);
  assert.ok(player.includes(`href="/title/${seriesId}"`));
  assert.ok(player.includes('← К сериям'));
  const anonymous = await request(`/title/${seriesId}`, null);
  assert.equal(anonymous.status, 307);
  assert.ok(anonymous.headers.get('location').includes('/auth?return_to='));
  assert.equal((await anonymous.text()).includes(seriesName), false);
  await html(`/title/${randomUUID()}`, accounts[1], 404);
  console.log('PASS: per-account profile initials; one card per title; film/series detail pages; season grouping; personal continuation; metadata; author-only editor; player back links and login gate.');
} finally {
  if (db) {
    for (const account of accounts) {
      db.prepare('DELETE FROM progress WHERE user_id = ?').run(account.userId);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(account.userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(account.userId);
    }
    for (const id of [seriesId, filmId]) { db.prepare('DELETE FROM media WHERE title_id = ?').run(id); db.prepare('DELETE FROM titles WHERE id = ?').run(id); }
    db.prepare('DELETE FROM registration_attempts WHERE bucket_key = ?').run(createHash('sha256').update(`registration:${address}`).digest('hex'));
    db.close();
  }
}
