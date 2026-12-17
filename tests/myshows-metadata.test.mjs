import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalMetadataSource } from '../lib/metadata-fetch.ts';
import { parseMyshowsEpisodes, fillMissingEpisodeNames } from '../lib/episode-metadata.ts';
import { parseMyshowsMetadata, readMyshows } from '../lib/myshows-metadata.ts';
import { allowedPosterUrl } from '../lib/poster-files.ts';

const poster = 'https://media.myshows.me/shows/normal/7/25/725b355da35cb44fd71a73554b30af6c.jpg';
const fixture = { id: 83880, title: 'Капли Бога', description: '<p>История о семье.<br>Вино &amp; наследство.</p>', year: 2023, kinopoiskRating: 7.875, imdbRating: 8, genreIds: [6], image: poster, episodes: {
  '99': { showId: 83880, seasonNumber: 2, episodeNumber: 1, title: 'The Present', isSpecial: false },
  '37': { showId: 83880, seasonNumber: 1, episodeNumber: 3, title: 'Duel', isSpecial: false },
  '1': { showId: 83880, seasonNumber: 1, episodeNumber: 1, title: 'A Father', isSpecial: false },
} };

test('MyShows accepts only a canonical show URL and keeps Kinopoisk compatibility', () => {
  assert.deepEqual(canonicalMetadataSource(' https://www.myshows.me/view/83880/?redirect=http://localhost/#x '), { provider: 'myshows', showId: 83880, sourceUrl: 'https://myshows.me/view/83880/' });
  assert.equal(canonicalMetadataSource('https://kinopoisk.ru/series/4909330/').provider, 'kinopoisk');
  for (const url of ['http://myshows.me/view/1/', 'https://myshows.me:444/view/1/', 'https://user:pass@myshows.me/view/1/', 'https://myshows.me.evil.example/view/1/', 'https://evil.example/view/1/', 'https://127.0.0.1/view/1/', 'https://myshows.me/view/episode/1/', 'https://myshows.me/view/0/', 'https://myshows.me/view/%31/', 'https://myshows.me/view/1234567890/', '', null, {}]) assert.throws(() => canonicalMetadataSource(url));
});

test('metadata imports Russian plain text, poster and explicit episode numbers', () => {
  const { metadata, episodes } = parseMyshowsMetadata(fixture, 83880, [{ id: 6, title: 'Драма' }, { id: 1, title: 'Комедия' }]);
  assert.equal(metadata.title, 'Капли Бога'); assert.equal(metadata.description, 'История о семье. Вино & наследство.');
  assert.equal(metadata.genre, 'Драма'); assert.equal(metadata.year, 2023); assert.equal(metadata.rating, 7.9);
  assert.equal(metadata.posterUrl, poster); assert.equal(metadata.kind, 'series'); assert.match(metadata.notice, /Кинопоиск/);
  assert.deepEqual(episodes, [{ seasonNumber: 1, episodeNumber: 1, name: 'A Father' }, { seasonNumber: 1, episodeNumber: 3, name: 'Duel' }, { seasonNumber: 2, episodeNumber: 1, name: 'The Present' }]);
  const filled = fillMissingEpisodeNames([{ seasonNumber: 2, episodeNumber: 1, episodeTitle: 'Серия 1' }, { seasonNumber: 1, episodeNumber: 1, episodeTitle: 'Моё название' }], episodes);
  assert.equal(filled.count, 1); assert.deepEqual(filled.episodes.map((e) => e.episodeTitle), ['The Present', 'Моё название']);
});

test('missing Russian text is not replaced with English; invalid values are discarded', () => {
  const { metadata } = parseMyshowsMetadata({ ...fixture, description: 'An English synopsis', image: 'http://127.0.0.1/private', year: 9999, kinopoiskRating: null, imdbRating: 8.04 }, 83880);
  assert.equal(metadata.description, null); assert.match(metadata.notice, /Русского описания нет/);
  assert.equal(metadata.posterUrl, null); assert.equal(metadata.year, null); assert.equal(metadata.rating, 8); assert.match(metadata.notice, /IMDb/);
  assert.throws(() => parseMyshowsMetadata({ ...fixture, id: 123 }, 83880));
  assert.throws(() => parseMyshowsMetadata({}, 83880));
  const clean = parseMyshowsMetadata({ ...fixture, description: '<script>bad()</script>Русский &#x110000; &#55296; &nbsp; текст' }, 83880).metadata;
  assert.equal(clean.description, 'Русский текст');
});

test('episodes exclude specials, foreign shows, malformed slots and duplicates', () => {
  assert.deepEqual(parseMyshowsEpisodes([
    { showId: 1, seasonNumber: 1, episodeNumber: 1, title: 'First' },
    { showId: 1, seasonNumber: 1, episodeNumber: 1, title: 'Duplicate' },
    { showId: 2, seasonNumber: 1, episodeNumber: 2, title: 'Foreign' },
    { showId: 1, seasonNumber: 0, episodeNumber: 1, title: 'Special' },
    { showId: 1, seasonNumber: 1, episodeNumber: 3, title: 'Special', isSpecial: true },
    { showId: 1, seasonNumber: 1, episodeNumber: '4', title: 'Bad number' },
    { showId: 1, seasonNumber: 1, episodeNumber: 5, title: '' },
    { showId: 1, seasonNumber: 1, episodeNumber: 6, title: 'x'.repeat(301) },
  ], 1), [{ seasonNumber: 1, episodeNumber: 1, name: 'First' }]);
});

test('MyShows images allow only the real cover CDN path', () => {
  assert.equal(allowedPosterUrl(poster).href, poster);
  for (const url of [poster.replace('https:', 'http:'), poster.replace('media.myshows.me', 'media.myshows.me.evil.example'), poster.replace('/shows/normal/', '/private/'), poster.replace('.jpg', '.svg'), poster.replace('media.myshows.me', 'user:pass@media.myshows.me'), poster.replace('media.myshows.me', 'media.myshows.me:444')]) assert.throws(() => allowedPosterUrl(url));
});

const rpcResponse = (result) => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
test('read uses only fixed public RPC methods with Russian language and no auth forwarding', async () => {
  const methods = [];
  const data = await readMyshows(83880, { fetcher: async (url, init) => {
    assert.equal(url, 'https://api.myshows.me/v2/rpc/'); assert.equal(init.redirect, 'manual');
    assert.equal(init.headers['Accept-Language'], 'ru'); assert.equal(init.headers.Cookie, undefined); assert.equal(init.headers.Authorization, undefined);
    const body = JSON.parse(init.body); methods.push(body.method);
    if (body.method === 'shows.Genres') return rpcResponse([{ id: 6, title: 'Драма' }]);
    assert.equal(body.method, 'shows.GetById'); assert.deepEqual(body.params, { showId: 83880, withEpisodes: true });
    return rpcResponse(fixture);
  } });
  assert.equal(data.metadata.genre, 'Драма'); assert.equal(data.episodes.length, 3); assert.equal(methods.length, 2);
});

test('upstream redirects, errors, oversized bodies and timeouts fail safely', async () => {
  let calls = 0;
  await assert.rejects(readMyshows(83880, { includeGenres: false, fetcher: async () => { calls++; return new Response('', { status: 302, headers: { Location: 'http://localhost/private' } }); } }), (error) => error.status === 422);
  assert.equal(calls, 1);
  await assert.rejects(readMyshows(83880, { includeGenres: false, fetcher: async () => new Response('{"error":{"code":-32600}}') }), (error) => error.status === 422);
  await assert.rejects(readMyshows(83880, { includeGenres: false, maxBytes: 20, fetcher: async () => rpcResponse(fixture) }), (error) => error.status === 422);
  await assert.rejects(readMyshows(83880, { includeGenres: false, timeoutMs: 10, fetcher: (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true })) }), (error) => error.status === 422);
  await assert.rejects(readMyshows(-1, { fetcher: async () => { throw new Error('Must not fetch'); } }), (error) => error.status === 400);
  const noGenres = await readMyshows(83880, { fetcher: async (_url, init) => JSON.parse(init.body).method === 'shows.GetById' ? rpcResponse(fixture) : new Response('', { status: 500 }) });
  assert.equal(noGenres.metadata.genre, null); assert.equal(noGenres.metadata.title, fixture.title);
});
