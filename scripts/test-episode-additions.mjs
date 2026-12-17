import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { posterContentType } from '../lib/poster-files.ts';

// Local, isolated fixtures only. Never run mutations on the published library.
const origin = 'http://localhost:3000';
const inviteCode = process.env.RENFLIX_TEST_INVITE_CODE;
assert.ok(inviteCode, 'Set RENFLIX_TEST_INVITE_CODE for local fixtures.');
const marker = randomUUID();
const address = `2001:db8:${marker.slice(0, 4)}:${marker.slice(4, 8)}::a`;
const accounts = [], uploads = [], titles = [];
let db;
const request = (path, init = {}, account = accounts[0]) => fetch(origin + path, { ...init, redirect: 'manual', headers: { 'CF-Connecting-IP': address, ...(account ? { Cookie: account.cookie } : {}), ...init.headers } });
const post = (path, body, account) => request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, account);
async function expected(response, status = 200) {
  assert.equal(response.status, status, `${response.url}: ${await response.clone().text()}`);
  return response;
}
const getTitle = async (id) => (await (await expected(await request(`/api/library/${id}`))).json()).title;
async function readyUpload(account = accounts[0]) {
  const bytes = new Uint8Array(256).fill(42);
  const upload = await (await expected(await post('/api/uploads', { name: `${randomUUID()}.mp4`, size: bytes.length }, account))).json();
  uploads.push({ id: upload.id, account });
  await expected(await request(`/api/uploads/${upload.id}?part=1`, { method: 'PUT', body: bytes }, account));
  await expected(await request(`/api/uploads/${upload.id}`, { method: 'POST' }, account));
  return upload.id;
}
const addition = (uploadId, seasonNumber, episodeNumber, episodeTitle = `Серия ${episodeNumber}`) => ({ uploadId, seasonNumber, episodeNumber, episodeTitle });
const formFor = (title, episodes) => {
  const form = new FormData(); form.set('updatedAt', String(title.updatedAt)); form.set('episodes', JSON.stringify(episodes)); return form;
};
const append = (title, episodes, account = accounts[0], form = formFor(title, episodes)) => request(`/api/library/${title.id}/episodes`, { method: 'POST', body: form }, account);
const uploadState = (id) => db.prepare('SELECT state FROM uploads WHERE id = ?').get(id)?.state;

try {
  await expected(await request(`/api/library/${randomUUID()}/episodes`, { method: 'POST' }, null), 401);
  for (let index = 0; index < 2; index += 1) {
    const response = await expected(await post('/api/auth/register', { email: `episodes-${marker}-${index}@renflix.test`, password: randomUUID(), displayName: `Episodes ${index}`, inviteCode }, null), 201);
    const { user } = await response.json(); accounts.push({ userId: user.userId, cookie: response.headers.get('set-cookie').split(';')[0] });
  }
  const folder = join(process.cwd(), '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
  for (const file of await readdir(folder)) {
    if (!file.endsWith('.sqlite')) continue;
    const candidate = new DatabaseSync(join(folder, file));
    if (candidate.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get() && candidate.prepare('SELECT id FROM users WHERE id = ?').get(accounts[0].userId)) { db = candidate; break; }
    candidate.close();
  }
  assert.ok(db); db.exec('PRAGMA busy_timeout = 5000');
  const coverBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9xkAAAAASUVORK5CYII=', 'base64');
  for (const kind of ['series', 'film']) {
    const original = await readyUpload();
    const form = new FormData();
    form.set('name', `${kind} ${marker}`); form.set('kind', kind); form.set('season', '1');
    form.set('description', 'Keep this description'); form.set('sourceUrl', 'https://www.kinopoisk.ru/series/4909330/');
    form.set('episodeTitleList', JSON.stringify(['Начало, часть 1'])); form.append('videoUploadIds', original);
    if (kind === 'series') {
      form.set('poster', new File([coverBytes], 'cover.png', { type: 'image/png' }));
      form.append('subtitles', new File(['WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nOriginal'], 'original.ru.vtt'));
    }
    const saved = await (await expected(await request('/api/library', { method: 'POST', body: form }))).json();
    titles.push(saved.titleId);
  }
  let title = await getTitle(titles[0]);
  const originalId = title.media[0].id;
  assert.equal(title.media[0].episodeTitle, 'Начало, часть 1', 'Comma must not split a title.');
  for (const [index, account] of accounts.entries()) await expected(await post('/api/progress', { mediaId: originalId, positionSeconds: 20 + index * 30, durationSeconds: 100 }, account));
  const variantId = await readyUpload();
  await expected(await post(`/api/media/${originalId}/qualities`, { uploadId: variantId, width: 854, height: 480, durationSeconds: 100 }));
  title = await getTitle(title.id);
  const originalMedia = title.media[0], originalPosterKey = title.posterKey;
  const second = await readyUpload(), third = await readyUpload();
  const episodes = [addition(second, 1, 2, 'Вторая, часть 1'), addition(third, 1, 3)];
  const form = formFor(title, episodes);
  // Deliberately reverse subtitle field order: mapping must use upload IDs.
  form.append(`subtitles:${third}`, new File(['WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nThird'], 'third.en.vtt'));
  form.append(`subtitles:${second}`, new File(['1\n00:00:00,000 --> 00:00:01,000\nSecond'], 'second.ru.srt'));
  await expected(await append(title, episodes, accounts[1], form), 403);
  await expected(await append(await getTitle(titles[1]), episodes), 400);
  await expected(await request(`/api/library/${title.id}/episodes`, { method: 'POST', body: form, headers: { Origin: 'https://evil.example' } }), 403);
  assert.equal(uploadState(second), 'ready');
  const firstVersion = title.updatedAt;
  title = (await (await expected(await append(title, episodes, accounts[0], form))).json()).title;
  assert.equal(title.media.length, 3); assert.ok(title.updatedAt > firstVersion);
  assert.deepEqual(title.media.find((item) => item.id === originalId), originalMedia);
  assert.equal(title.posterKey, originalPosterKey); assert.equal(title.description, 'Keep this description');
  assert.equal(title.media.find((item) => item.id === second).subtitles[0].label, 'second.ru');
  assert.equal(title.media.find((item) => item.id === third).subtitles[0].language, 'en');
  const subtitleId = title.media.find((item) => item.id === second).subtitles[0].id;
  const subtitle = await expected(await request(`/api/subtitles/${subtitleId}`, {}, accounts[1]));
  assert.match(await subtitle.text(), /00:00:00\.000/);
  const retry = await (await expected(await append(title, episodes, accounts[0], form))).json();
  assert.equal(retry.alreadyAdded, true); assert.equal(retry.title.media.length, 3);
  await expected(await request(`/api/uploads/${second}`, { method: 'DELETE' }), 409);

  const nextSeason = await readyUpload();
  const old = title;
  title = (await (await expected(await append(title, [addition(nextSeason, 2, 1, 'Новый сезон')]))).json()).title;
  assert.equal(title.media.length, 4); assert.equal(title.media.find((item) => item.id === nextSeason).seasonNumber, 2);
  const duplicate = await readyUpload();
  await expected(await append(title, [addition(duplicate, 2, 1)]), 409); assert.equal(uploadState(duplicate), 'ready');
  await expected(await append(old, [addition(duplicate, 2, 2)]), 409); assert.equal(uploadState(duplicate), 'ready');
  await expected(await append(title, [addition(duplicate, 2, 2), addition(duplicate, 2, 3)]), 400);
  const foreign = await readyUpload(accounts[1]);
  await expected(await append(title, [addition(duplicate, 2, 2), addition(foreign, 2, 3)]), 409);
  assert.equal(uploadState(duplicate), 'ready', 'Partially claimed own uploads are released.');
  assert.equal(uploadState(foreign), 'ready', 'Foreign uploads are untouched.');
  const invalidSubtitle = formFor(title, [addition(duplicate, 2, 2)]);
  invalidSubtitle.append(`subtitles:${originalId}`, new File(['x'], 'foreign.srt'));
  await expected(await append(title, [], accounts[0], invalidSubtitle), 400);
  const competitor = await readyUpload();
  const concurrent = await Promise.all([duplicate, competitor].map((id) => append(title, [addition(id, 2, 2)])));
  assert.deepEqual(concurrent.map((response) => response.status).sort(), [200, 409]);
  title = await getTitle(title.id); assert.equal(title.media.length, 5);
  const won = [duplicate, competitor].find((id) => title.media.some((item) => item.id === id));
  const lost = [duplicate, competitor].find((id) => id !== won);
  assert.equal(uploadState(won), 'used'); assert.equal(uploadState(lost), 'ready');

  // A simultaneous title edit cannot partially rename episodes while an append wins.
  const edit = new FormData();
  edit.set('updatedAt', String(title.updatedAt)); edit.set('name', 'Concurrent edit'); edit.set('kind', 'series');
  edit.set('description', title.description); edit.set('sourceUrl', title.sourceUrl);
  edit.set('episodes', JSON.stringify(title.media.map((item) => ({ id: item.id, seasonNumber: item.seasonNumber, episodeNumber: item.episodeNumber, episodeTitle: `Edited ${item.episodeNumber}` }))));
  const beforeRace = title;
  const race = await Promise.all([request(`/api/library/${title.id}`, { method: 'PATCH', body: edit }), append(title, [addition(lost, 2, 3)])]);
  assert.deepEqual(race.map((response) => response.status).sort(), [200, 409]);
  title = await getTitle(title.id);
  if (race[0].status === 200) {
    assert.equal(title.name, 'Concurrent edit'); assert.equal(title.media.length, beforeRace.media.length);
    assert.ok(title.media.every((item) => item.episodeTitle === `Edited ${item.episodeNumber}`)); assert.equal(uploadState(lost), 'ready');
  } else {
    assert.equal(title.name, beforeRace.name); assert.equal(title.media.length, beforeRace.media.length + 1);
    for (const item of beforeRace.media) assert.deepEqual(title.media.find((entry) => entry.id === item.id), item);
  }
  for (const [index, account] of accounts.entries()) {
    const progress = await (await expected(await request(`/api/progress?mediaId=${originalId}`, {}, account))).json();
    assert.equal(progress.progress[originalId].positionSeconds, 20 + index * 30);
  }
  const catalog = await (await expected(await request('/api/catalog', {}, accounts[1]))).json();
  assert.equal(catalog.titles.filter((item) => titles.includes(item.id)).length, 2);
  assert.equal(catalog.titles.find((item) => item.id === title.id).canEdit, false);
  const range = await expected(await request(`/api/media/${nextSeason}`, { headers: { Range: 'bytes=0-1' } }, accounts[1]), 206);
  assert.deepEqual(new Uint8Array(await range.arrayBuffer()), new Uint8Array([42, 42]));
  await expected(await request(title.posterUrl, {}, accounts[1]));
  const editor = await expected(await request(`/studio/${title.id}`));
  const editorHtml = await editor.text(); assert.ok(editorHtml.includes('Добавить серии')); assert.ok(editorHtml.includes('Названия по ссылке')); assert.ok(editorHtml.includes('Создать новый сезон'));
  await expected(await request(`/studio/${title.id}`, {}, accounts[1]), 404);
  const filmHtml = await (await expected(await request(`/studio/${titles[1]}`))).text(); assert.equal(filmHtml.includes('episode-upload-panel'), false);
  const detail = (await (await expected(await request(`/title/${title.id}`, {}, accounts[1]))).text()).replace(/<!--[\s\S]*?-->/g, ''); assert.ok(detail.includes('Сезон 2'));
  await expected(await post('/api/metadata/episodes', { url: 'https://www.kinopoisk.ru/series/4909330/' }, null), 401);
  for (const url of ['http://localhost:3000/', 'https://www.kinopoisk.ru.evil.example/series/1/', 'https://www.kinopoisk.ru/series/../1/']) await expected(await post('/api/metadata/episodes', { url }), 400);
  await expected(await request('/api/metadata/episodes', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ url: title.sourceUrl }) }), 403);
  const liveNames = await post('/api/metadata/episodes', { url: 'https://www.kinopoisk.ru/series/4909330/' });
  assert.ok([200, 422].includes(liveNames.status), `Unexpected metadata response: ${liveNames.status}`);
  const metadata = await liveNames.json();
  if (liveNames.status === 200) { assert.ok(metadata.episodes.length); console.log(`Live Kinopoisk import: ${metadata.episodes.length} episode names.`); }
  else { assert.ok(metadata.error.includes('Кинопоиск')); console.log('Live Kinopoisk import unavailable; safe manual-input fallback confirmed.'); }

  // Exercise the real Russian-language provider through the same authenticated
  // endpoints as the editor, including saving/reloading the imported poster.
  const myshowsUrl = 'https://myshows.me/view/83880/';
  for (const path of ['/api/metadata', '/api/metadata/episodes']) {
    await expected(await post(path, { url: myshowsUrl }, null), 401);
    await expected(await post(path, { url: 'https://myshows.me.evil.example/view/83880/' }), 400);
    await expected(await request(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ url: myshowsUrl }) }), 403);
  }
  const imported = await (await expected(await post('/api/metadata', { url: myshowsUrl }))).json();
  assert.equal(imported.metadata.title, 'Капли Бога');
  assert.match(imported.metadata.description, /Камилла/); assert.doesNotMatch(imported.metadata.description, /<[^>]+>/);
  assert.equal(imported.metadata.genre, 'Драма'); assert.equal(imported.metadata.year, 2023);
  assert.equal(imported.metadata.sourceUrl, myshowsUrl); assert.ok(imported.episodes.length >= 16);
  assert.equal(imported.episodes.find((e) => e.seasonNumber === 1 && e.episodeNumber === 1).name, 'A Father');
  assert.equal(imported.episodes.find((e) => e.seasonNumber === 2 && e.episodeNumber === 1).name, 'The Present');
  const namesOnly = await (await expected(await post('/api/metadata/episodes', { url: myshowsUrl }))).json();
  assert.deepEqual(namesOnly.episodes, imported.episodes);
  await expected(await post('/api/posters/import', { url: imported.metadata.posterUrl }, null), 401);
  await expected(await post('/api/posters/import', { url: 'https://media.myshows.me.evil.example/shows/normal/x.jpg' }), 400);
  const imageResponse = await expected(await post('/api/posters/import', { url: imported.metadata.posterUrl }));
  const imageBytes = new Uint8Array(await imageResponse.arrayBuffer()); assert.ok(imageBytes.length > 1000);
  const imageType = posterContentType(imageBytes); assert.ok(imageType);
  assert.equal(imageResponse.headers.get('content-type'), imageType);
  const metadataEdit = new FormData();
  metadataEdit.set('updatedAt', String(title.updatedAt)); metadataEdit.set('name', imported.metadata.title); metadataEdit.set('kind', 'series');
  for (const field of ['description', 'year', 'genre', 'rating', 'sourceUrl']) metadataEdit.set(field, String(imported.metadata[field] ?? ''));
  const namedEpisodes = title.media.map((item) => ({ id: item.id, seasonNumber: item.seasonNumber, episodeNumber: item.episodeNumber, episodeTitle: imported.episodes.find((e) => e.seasonNumber === item.seasonNumber && e.episodeNumber === item.episodeNumber)?.name ?? item.episodeTitle }));
  const extension = imageType === 'image/webp' ? 'webp' : imageType === 'image/png' ? 'png' : 'jpg';
  metadataEdit.set('episodes', JSON.stringify(namedEpisodes)); metadataEdit.set('poster', new File([imageBytes], `myshows.${extension}`, { type: imageType }));
  await expected(await request(`/api/library/${title.id}`, { method: 'PATCH', body: metadataEdit }, accounts[1]), 403);
  await expected(await request(`/api/library/${title.id}`, { method: 'PATCH', body: metadataEdit }));
  const reloaded = await getTitle(title.id);
  assert.equal(reloaded.description, imported.metadata.description); assert.equal(reloaded.sourceUrl, myshowsUrl);
  assert.equal(reloaded.media.find((e) => e.seasonNumber === 2 && e.episodeNumber === 1).episodeTitle, 'The Present');
  const reloadedPoster = await expected(await request(reloaded.posterUrl, {}, accounts[1]));
  assert.deepEqual(new Uint8Array(await reloadedPoster.arrayBuffer()), imageBytes);
  const refreshedEditor = await (await expected(await request(`/studio/${title.id}`))).text();
  assert.ok(refreshedEditor.includes('Ссылка на MyShows или Кинопоиск')); assert.ok(refreshedEditor.includes('select-wrap'));
  console.log(`PASS: live MyShows Russian metadata, ${imported.episodes.length} episode names, imported ${imageType} saved/reloaded; own auth, owner-only edits and safe source/CDN guards.`);
  console.log('PASS: append episodes/new seasons; explicit subtitles; uploader-only authorization; stale/duplicate/foreign uploads; idempotent retry; concurrent appends/edits; original files/covers/qualities and personal progress preserved; shared playback; metadata endpoint guards.');
} finally {
  if (db) {
    for (const account of accounts) db.prepare("UPDATE uploads SET state = 'ready', release_id = NULL WHERE user_id = ?").run(account.userId);
    for (const upload of uploads) await request(`/api/uploads/${upload.id}`, { method: 'DELETE' }, upload.account).catch(() => undefined);
    for (const titleId of titles) {
      db.prepare('DELETE FROM media_variants WHERE media_id IN (SELECT id FROM media WHERE title_id = ?)').run(titleId);
      db.prepare('DELETE FROM subtitles WHERE media_id IN (SELECT id FROM media WHERE title_id = ?)').run(titleId);
      db.prepare('DELETE FROM media WHERE title_id = ?').run(titleId);
      db.prepare('DELETE FROM titles WHERE id = ?').run(titleId);
    }
    for (const account of accounts) {
      db.prepare('DELETE FROM progress WHERE user_id = ?').run(account.userId);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(account.userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(account.userId);
      for (const scope of ['upload-init', 'episode-metadata', 'metadata', 'poster-import']) db.prepare('DELETE FROM request_limits WHERE bucket_key = ?').run(createHash('sha256').update(`${scope}:${account.userId}`).digest('hex'));
    }
    db.prepare('DELETE FROM registration_attempts WHERE bucket_key = ?').run(createHash('sha256').update(`registration:${address}`).digest('hex'));
    db.close();
  }
}
