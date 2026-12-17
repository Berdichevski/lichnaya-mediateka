import test from 'node:test';
import assert from 'node:assert/strict';
import { missingBackgroundQualities, planBackgroundQualitySources, qualityMediaLabel } from '../lib/background-quality-selection.ts';

const quality = (height) => ({ id: String(height), height, width: height * 2, durationSeconds: 1, fileName: `${height}.mp4`, contentType: 'video/mp4', sizeBytes: 1, adaptive: false });
const episode = (id, season, number, qualities = [], fileName = `${id}.mp4`, sourceHeight = null) => ({ id, seasonNumber: season, episodeNumber: number, episodeTitle: `Серия ${number}`, fileName, sourceWidth: sourceHeight ? sourceHeight * 2 : null, sourceHeight, qualities });
const file = (name) => ({ name, size: 10 });

test('missing qualities excludes versions that already exist regardless of delivery format', () => {
  assert.deepEqual(missingBackgroundQualities(episode('one', 1, 1, [quality(360)])), [720]);
  assert.deepEqual(missingBackgroundQualities(episode('two', 1, 2, [quality(360), quality(720)])), []);
});

test('original resolution satisfies equal and higher targets without upscaling', () => {
  assert.deepEqual(missingBackgroundQualities(episode('720', 1, 1, [], '720.mp4', 720)), [360]);
  assert.deepEqual(missingBackgroundQualities(episode('360', 1, 2, [], '360.mp4', 360)), []);
  assert.deepEqual(missingBackgroundQualities(episode('1080', 1, 3, [], '1080.mp4', 1080)), [360, 720]);
});

test('series sources match SxxExx and only request missing versions', () => {
  const media = [episode('a', 2, 3, [quality(360)]), episode('b', 2, 4, [quality(360), quality(720)])];
  const plan = planBackgroundQualitySources('series', media, [file('Show.S02E03.mkv'), file('Show.S02E04.avi')]);
  assert.equal(plan.unmatched.length, 0);
  assert.deepEqual(plan.matches.map((match) => [match.media.id, match.targets]), [['a', [720]], ['b', []]]);
});

test('stored basename is a safe fallback and duplicate source files do not claim one episode twice', () => {
  const media = [episode('a', 1, 1, [], 'My episode.mp4')];
  const plan = planBackgroundQualitySources('series', media, [file('My episode.mkv'), file('My episode.avi')]);
  assert.equal(plan.matches.length, 1);
  assert.equal(plan.unmatched.length, 1);
});

test('a single film source maps to the film and labels episodes clearly', () => {
  const media = [episode('film', null, null, [])];
  const plan = planBackgroundQualitySources('film', media, [file('unrelated-source.mkv')]);
  assert.equal(plan.matches[0].media.id, 'film');
  assert.equal(qualityMediaLabel(episode('a', 2, 3)), 'S02E03 · Серия 3');
});
