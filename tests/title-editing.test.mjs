import test from 'node:test';
import assert from 'node:assert/strict';
import { titleFields, editedEpisodes } from '../lib/title-metadata.ts';
import { posterContentType, validatePoster, allowedPosterUrl, fetchPoster } from '../lib/poster-files.ts';
import { qualityDimensions, sameDuration } from '../lib/video-quality.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9xkAAAAASUVORK5CYII=', 'base64');

test('title metadata validates numbers, bounds, and source URLs', () => {
  const form = new FormData();
  form.set('name', '  Новый фильм  '); form.set('kind', 'film'); form.set('year', '2024'); form.set('rating', '8.24');
  assert.deepEqual(titleFields(form), { name: 'Новый фильм', kind: 'film', year: 2024, rating: 8.2, description: null, genre: null, sourceUrl: null });
  for (const [key, value] of [['year', '-5'], ['rating', 'Infinity'], ['sourceUrl', 'javascript:alert(1)'], ['name', 'x'.repeat(301)], ['kind', 'unknown']]) {
    const input = new FormData(); for (const [k, v] of form) input.set(k, v); input.set(key, value);
    assert.throws(() => titleFields(input));
  }
});

test('episode editing cannot add, duplicate, or move foreign media IDs', () => {
  const entries = [{ id: 'one', seasonNumber: 2, episodeNumber: 3, episodeTitle: 'Название, с запятой' }, { id: 'two', seasonNumber: 2, episodeNumber: 4, episodeTitle: '' }];
  assert.equal(editedEpisodes(JSON.stringify(entries), ['one', 'two'], 'series')[0].episodeTitle, 'Название, с запятой');
  assert.equal(editedEpisodes(JSON.stringify(entries), ['one', 'two'], 'film')[0].seasonNumber, null);
  assert.throws(() => editedEpisodes(JSON.stringify([entries[0], entries[0]]), ['one', 'two'], 'series'));
  assert.throws(() => editedEpisodes(JSON.stringify(entries), ['one', 'foreign'], 'series'));
  assert.throws(() => editedEpisodes(JSON.stringify(entries.map((entry) => ({ ...entry, episodeNumber: 1 }))), ['one', 'two'], 'series'));
  assert.throws(() => editedEpisodes(JSON.stringify([{ ...entries[0], seasonNumber: 0 }, entries[1]]), ['one', 'two'], 'series'));
});

test('poster sniffing accepts real image bytes and rejects MIME-spoofed HTML/SVG', async () => {
  assert.equal(posterContentType(png), 'image/png');
  assert.equal(await validatePoster(new File([png], 'cover.png', { type: 'application/octet-stream' })), 'image/png');
  await assert.rejects(validatePoster(new File(['<svg onload="alert(1)">'], 'fake.jpg', { type: 'image/jpeg' })));
  await assert.rejects(validatePoster(new File([new Uint8Array(8 * 1024 ** 2 + 1)], 'huge.png', { type: 'image/png' })));
  assert.equal(posterContentType(new Uint8Array([0, 1, 2])), null);
});

test('poster import restricts hosts, paths, protocols and redirects', async () => {
  assert.equal(allowedPosterUrl('https://avatars.mds.yandex.net/get-kinopoisk-image/123/cover/orig').hostname, 'avatars.mds.yandex.net');
  for (const url of ['http://avatars.mds.yandex.net/get-kinopoisk-image/a', 'https://evil.test/a', 'https://avatars.mds.yandex.net.evil.test/get-kinopoisk-image/a', 'https://127.0.0.1/a', 'https://u:p@avatars.mds.yandex.net/get-kinopoisk-image/a', 'https://avatars.mds.yandex.net/other', 'https://avatars.mds.yandex.net:8080/get-kinopoisk-image/a']) assert.throws(() => allowedPosterUrl(url));
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (_url, init) => { assert.equal(init.redirect, 'manual'); return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/' } }); };
    await assert.rejects(fetchPoster('https://avatars.mds.yandex.net/get-kinopoisk-image/a'));
    globalThis.fetch = async () => new Response(png, { headers: { 'Content-Type': 'text/html' } });
    assert.equal((await fetchPoster('https://avatars.mds.yandex.net/get-kinopoisk-image/a')).contentType, 'image/png');
    globalThis.fetch = async () => new Response('<html>Access denied</html>', { headers: { 'Content-Type': 'image/jpeg' } });
    await assert.rejects(fetchPoster('https://avatars.mds.yandex.net/get-kinopoisk-image/a'));
  } finally { globalThis.fetch = originalFetch; }
});

test('quality dimensions and matching timelines are validated', () => {
  assert.deepEqual(qualityDimensions({ width: 1280, height: 720, durationSeconds: 3600.5 }), { width: 1280, height: 720, durationSeconds: 3600.5 });
  for (const value of [{ width: 1, height: 720, durationSeconds: 100 }, { width: 1280, height: Infinity, durationSeconds: 100 }, { width: 1280, height: 720, durationSeconds: 0 }, { width: '1280', height: 720, durationSeconds: 100 }]) assert.throws(() => qualityDimensions(value));
  assert.equal(sameDuration(100, 101), true);
  assert.equal(sameDuration(7200, 6000), false);
  assert.equal(sameDuration(NaN, 1), false);
});
