import test from 'node:test';
import assert from 'node:assert/strict';
import { titleSeasons, orderedEpisodes, watchTarget, watchPercent, isWatched, episodeCount, seasonCount } from '../lib/title-navigation.ts';

const episode = (id, seasonNumber, episodeNumber) => ({ id, seasonNumber, episodeNumber, episodeTitle: id, fileName: `${id}.mp4`, contentType: 'video/mp4', sizeBytes: 1, subtitles: [], qualities: [] });
const media = [episode('s2e2', 2, 2), episode('s1e2', 1, 2), episode('s2e1', 2, 1), episode('s1e1', 1, 1)];

test('title episodes group and sort by season without changing source records', () => {
  assert.deepEqual(titleSeasons(media).map((season) => [season.number, season.episodes.map((item) => item.id)]), [[1, ['s1e1', 's1e2']], [2, ['s2e1', 's2e2']]]);
  assert.equal(media[0].id, 's2e2');
  assert.equal(orderedEpisodes(media)[0].id, 's1e1');
  assert.deepEqual(titleSeasons([]), []);
});

test('continuation uses the latest personal episode, then advances after completion', () => {
  assert.equal(watchTarget(media, {}).id, 's1e1');
  const progress = { s1e2: { positionSeconds: 60, durationSeconds: 120, updatedAt: 2 }, s2e2: { positionSeconds: 10, durationSeconds: 120, updatedAt: 1 } };
  assert.equal(watchTarget(media, progress).id, 's1e2');
  progress.s1e2.positionSeconds = 120;
  assert.equal(watchTarget(media, progress).id, 's2e1');
  assert.equal(watchTarget(media, {}).id, 's1e1', 'another viewer starts independently');
  assert.equal(watchTarget([], {}), null);
});

test('films and older episodes with no numbering stay playable', () => {
  const film = [episode('film', null, null)];
  assert.equal(watchTarget(film, {}).id, 'film');
  assert.equal(titleSeasons(film)[0].number, 1);
  assert.equal(watchTarget(film, { film: { positionSeconds: 100, durationSeconds: 100 } }).id, 'film');
});

test('progress and Russian series counts are bounded and correctly labelled', () => {
  assert.equal(watchPercent({ positionSeconds: 300, durationSeconds: 100 }), 100);
  assert.equal(watchPercent({ positionSeconds: 20, durationSeconds: 0 }), 0);
  assert.equal(watchPercent({ positionSeconds: NaN, durationSeconds: 100 }), 0);
  assert.equal(isWatched({ positionSeconds: 96, durationSeconds: 100 }), true);
  assert.equal(isWatched({ positionSeconds: 60, durationSeconds: 100 }), false);
  assert.deepEqual([1, 2, 8, 11, 21].map(episodeCount), ['1 серия', '2 серии', '8 серий', '11 серий', '21 серия']);
  assert.equal(seasonCount(media), '2 сезона');
});
