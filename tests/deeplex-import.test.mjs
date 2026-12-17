import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allowedDeeplexVideoUrl,
  canonicalDeeplexOverviewUrl,
  mergeDeeplexMetadata,
  parseDeeplexImportItem,
  parseDeeplexOverviewHtml,
} from '../lib/deeplex-import.ts';

const directUrl = 'https://jesus.deeplex.cc/playlist/188314?cdn=1&s=a&e=b&hls=1&v=1&q=1080&hevc=0&vq=1080';
const poster = 'https://image.tmdb.org/t/p/w300/example.jpg';

test('Deeplex imports accept canonical movie and series cards plus the allowlisted video CDN', () => {
  assert.deepEqual(canonicalDeeplexOverviewUrl('https://watch.deeplex.cc/ov/movie/1122573'), {
    deeplexId: '1122573', kind: 'film', url: 'https://watch.deeplex.cc/ov/movie/1122573',
  });
  assert.deepEqual(canonicalDeeplexOverviewUrl('https://watch.deeplex.cc/ov/tv/1399'), {
    deeplexId: '1399', kind: 'series', url: 'https://watch.deeplex.cc/ov/tv/1399',
  });
  assert.equal(allowedDeeplexVideoUrl(directUrl), directUrl);
  for (const value of [
    'https://watch.deeplex.cc/ov/show/1',
    'https://watch.deeplex.cc/ov/movie/1?next=https://evil.example',
    'http://watch.deeplex.cc/ov/movie/1',
  ]) assert.throws(() => canonicalDeeplexOverviewUrl(value));
  for (const value of [
    'https://evil.example/playlist/1?s=a',
    'https://jesus.deeplex.cc.evil.example/playlist/1?s=a',
    'http://jesus.deeplex.cc/playlist/1?s=a',
    'https://jesus.deeplex.cc/playlist/1?s=a&redirect=http://127.0.0.1',
  ]) assert.throws(() => allowedDeeplexVideoUrl(value));
});

test('the owner export is validated and normalized without accepting hidden fields', () => {
  const item = parseDeeplexImportItem({
    title: '  Грязные   деньги ', rating: '7,6', deeplexId: '1122573',
    overviewUrl: 'https://watch.deeplex.cc/ov/movie/1122573', directUrl, poster,
  });
  assert.equal(item.title, 'Грязные деньги');
  assert.equal(item.rating, 7.6);
  assert.equal(item.posterUrl, poster);
  assert.equal(item.description, null);
  assert.equal(item.kind, 'film');
  assert.equal(item.seasonNumber, null);
  assert.equal(item.episodeNumber, null);
  assert.equal(parseDeeplexImportItem({ ...item, rating: '-' }).rating, null);
  assert.throws(() => parseDeeplexImportItem({ ...item, deeplexId: '7' }));
});

test('series imports preserve explicit season and episode numbers from the owner export', () => {
  const series = parseDeeplexImportItem({
    title: 'Очень странные дела', deeplexId: '66732', rating: '8.6',
    overviewUrl: 'https://watch.deeplex.cc/ov/tv/66732',
    directUrl: 'https://jesus.deeplex.cc/playlist/99?cdn=filmix&s=4&e=1&hls=1&v=0&q=1440&hevc=0&vq=token',
    poster,
  });
  assert.equal(series.kind, 'series');
  assert.equal(series.seasonNumber, 4);
  assert.equal(series.episodeNumber, 1);
  assert.equal(series.episodeTitle, 'Серия 1');
  assert.doesNotThrow(() => allowedDeeplexVideoUrl(`${series.directUrl}&h=series`));
  assert.throws(() => parseDeeplexImportItem({ ...series, overviewUrl: 'https://watch.deeplex.cc/ov/tv/66732', directUrl: directUrl.replace('s=a&e=b', 's=&e=') }));
});

test('Deeplex HTML fills missing metadata while JSON values keep precedence', () => {
  const html = `<html><head>
    <meta property="og:title" content="Название — Deeplex">
    <meta property="og:description" content="Описание из Deeplex">
    <meta property="og:image" content="${poster}">
    <script type="application/ld+json">{"@type":"Movie","name":"Структурированное название","datePublished":"2025-04-03","genre":["Драма","Триллер"],"aggregateRating":{"ratingValue":"8.1"}}</script>
  </head></html>`;
  const metadata = parseDeeplexOverviewHtml(html);
  assert.deepEqual(metadata, { title: 'Структурированное название', description: 'Описание из Deeplex', year: 2025, genre: 'Драма, Триллер', rating: 8.1, posterUrl: poster });
  const original = parseDeeplexImportItem({ title: 'Название из файла', rating: 7.6, overviewUrl: 'https://watch.deeplex.cc/ov/movie/1122573', directUrl, poster });
  const merged = mergeDeeplexMetadata(original, metadata);
  assert.equal(merged.title, 'Название из файла');
  assert.equal(merged.rating, 7.6);
  assert.equal(merged.description, 'Описание из Deeplex');
  assert.equal(merged.year, 2025);
});

test('TMDB poster import is restricted to image paths on the exact CDN host', async () => {
  const { allowedPosterUrl } = await import('../lib/poster-files.ts');
  assert.equal(allowedPosterUrl(poster).toString(), poster);
  for (const value of ['https://image.tmdb.org.evil.example/t/p/w300/a.jpg', 'https://image.tmdb.org/admin', 'http://image.tmdb.org/t/p/w300/a.jpg']) assert.throws(() => allowedPosterUrl(value));
});
