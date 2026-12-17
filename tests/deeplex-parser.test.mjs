import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  cleanText,
  exportPayload,
  isAllowedPlaybackUrl,
  isReadyResult,
  mergeResult,
  mergeSeriesEpisode,
  parseDeeplexPageUrl,
  progressPercent,
  readySourceCount,
  seriesEpisodeStats,
} from '../tools/deeplex-parser/parser-core.js';

test('parses Deeplex overview and watch URLs without exposing credentials', () => {
  assert.deepEqual(parseDeeplexPageUrl('https://watch.deeplex.cc/ov/movie/1122573'), {
    kind: 'film', deeplexType: 'movie', deeplexId: '1122573',
  });
  assert.deepEqual(parseDeeplexPageUrl('https://watch.deeplex.cc/watch/tv/60948'), {
    kind: 'series', deeplexType: 'tv', deeplexId: '60948',
  });
  assert.equal(parseDeeplexPageUrl('https://example.com/watch/movie/1'), null);
});

test('accepts only HTTPS playback URLs hosted by Deeplex', () => {
  assert.equal(isAllowedPlaybackUrl('https://jesus.deeplex.cc/playlist/1?h=ok'), true);
  assert.equal(isAllowedPlaybackUrl('http://jesus.deeplex.cc/playlist/1'), false);
  assert.equal(isAllowedPlaybackUrl('https://deeplex.cc.evil.example/video.mp4'), false);
});

test('merges retries by Deeplex media identity', () => {
  const original = [{ deeplexType: 'movie', deeplexId: '7', title: 'Фильм', status: 'unavailable' }];
  const merged = mergeResult(original, { deeplexType: 'movie', deeplexId: '7', title: 'Фильм', status: 'ready', directUrl: 'https://jesus.deeplex.cc/video/7' });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].status, 'ready');
});

test('exports database-ready results and truthful counters', () => {
  const payload = exportPayload({
    collectionUrl: 'https://watch.deeplex.cc/more/example',
    limit: 2,
    items: [
      { title: cleanText('  Первый   фильм '), status: 'ready', directUrl: 'https://jesus.deeplex.cc/video/1' },
      { title: 'Второй фильм', status: 'unavailable' },
    ],
  });
  assert.equal(payload.version, 2);
  assert.equal(payload.provider, 'deeplex');
  assert.equal(payload.requested, 2);
  assert.equal(payload.ready, 1);
  assert.equal(payload.items.length, 2);
  assert.equal(progressPercent(1, 2), 50);
});

test('serial episodes merge by season and episode while preserving resume data', () => {
  let seasons = mergeSeriesEpisode([], { seasonNumber: 2, episodeNumber: 3, episodeTitle: 'Третья', status: 'queued' });
  seasons = mergeSeriesEpisode(seasons, { seasonNumber: 1, episodeNumber: 2, episodeTitle: 'Вторая', status: 'ready', directUrl: 'https://jesus.deeplex.cc/video/s1e2' });
  seasons = mergeSeriesEpisode(seasons, { seasonNumber: 2, episodeNumber: 3, status: 'ready', directUrl: 'https://jesus.deeplex.cc/video/s2e3' });
  assert.deepEqual(seasons.map((season) => season.seasonNumber), [1, 2]);
  assert.equal(seasons[1].episodes[0].episodeTitle, 'Третья');
  assert.equal(seasons[1].episodes[0].status, 'ready');
  assert.deepEqual(seriesEpisodeStats({ seasons }), { total: 2, ready: 2, failed: 0 });
});

test('source counters include every ready series episode, not only title cards', () => {
  const items = [
    { title: 'Фильм', kind: 'film', status: 'ready', directUrl: 'https://jesus.deeplex.cc/video/movie' },
    {
      title: 'Сериал',
      kind: 'series',
      seasons: [{ seasonNumber: 1, episodes: [
        { episodeNumber: 1, status: 'ready', directUrl: 'https://jesus.deeplex.cc/video/s1e1' },
        { episodeNumber: 2, status: 'unavailable' },
      ] }],
    },
  ];
  assert.equal(readySourceCount(items), 2);
  assert.deepEqual(seriesEpisodeStats(items[1]), { total: 2, ready: 1, failed: 1 });
  const payload = exportPayload({ items, limit: 2 });
  assert.equal(payload.ready, 2);
  assert.equal(payload.readyEpisodes, 1);
});

test('only fully resolved films and series are skipped during a retry', () => {
  assert.equal(isReadyResult({ kind: 'film', status: 'ready', directUrl: 'https://jesus.deeplex.cc/video/movie' }), true);
  assert.equal(isReadyResult({ kind: 'film', status: 'unavailable' }), false);
  assert.equal(isReadyResult({
    kind: 'series',
    status: 'ready',
    seasons: [{ seasonNumber: 1, episodes: [
      { episodeNumber: 1, status: 'ready', directUrl: 'https://jesus.deeplex.cc/video/s1e1' },
    ] }],
  }), true);
  assert.equal(isReadyResult({
    kind: 'series',
    status: 'partial',
    seasons: [{ seasonNumber: 1, episodes: [
      { episodeNumber: 1, status: 'ready', directUrl: 'https://jesus.deeplex.cc/video/s1e1' },
      { episodeNumber: 2, status: 'unavailable' },
    ] }],
  }), false);
});

test('extension has scoped permissions and never reads browser credentials', async () => {
  const manifest = JSON.parse(await readFile(new URL('../tools/deeplex-parser/manifest.json', import.meta.url), 'utf8'));
  const runner = await readFile(new URL('../tools/deeplex-parser/runner.js', import.meta.url), 'utf8');
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.host_permissions, ['https://watch.deeplex.cc/*', 'https://*.deeplex.cc/*']);
  assert.equal(manifest.permissions.includes('cookies'), false);
  assert.equal(/localStorage|document\.cookie|APP_AUTH_TOKEN|password/i.test(runner), false);
});

test('collection cards are activated through their visible child with bounded retries', async () => {
  const runner = await readFile(new URL('../tools/deeplex-parser/runner.js', import.meta.url), 'utf8');
  assert.match(runner, /document\.elementFromPoint/);
  assert.match(runner, /for \(let attempt = 0; attempt < 4; attempt \+= 1\)/);
  assert.match(runner, /new PointerEvent\('pointerdown'/);
  assert.doesNotMatch(runner, /match\.click\(\)/);
});

test('overview playback and serial seasons wait for delayed Deeplex controls', async () => {
  const runner = await readFile(new URL('../tools/deeplex-parser/runner.js', import.meta.url), 'utf8');
  assert.match(runner, /const OVERVIEW_SETTLE_MS = 900;/);
  assert.match(runner, /const OVERVIEW_CONTROLS_TIMEOUT_MS = 15_000;/);
  assert.match(runner, /const deadline = Date\.now\(\) \+ 12_000;/);
});
