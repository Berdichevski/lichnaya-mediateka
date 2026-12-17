import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { completeAndOpenNext, completedEpisodeProgress, NEXT_EPISODE_LEAD_SECONDS, nextEpisodePath, shouldOfferNextEpisode } from '../lib/next-episode.ts';

test('the next-episode offer appears only in the final minute when another episode exists', () => {
  assert.equal(NEXT_EPISODE_LEAD_SECONDS, 60);
  assert.equal(shouldOfferNextEpisode(3539.9, 3600, 'next'), false);
  assert.equal(shouldOfferNextEpisode(3540, 3600, 'next'), true);
  assert.equal(shouldOfferNextEpisode(3600, 3600, 'next'), true);
  assert.equal(shouldOfferNextEpisode(3540, 3600, null), false);
  assert.equal(shouldOfferNextEpisode(1, 0, 'next'), false);
  assert.equal(shouldOfferNextEpisode(Number.NaN, 3600, 'next'), false);
});

test('completion saves an exact 100-percent progress record before navigation', async () => {
  assert.deepEqual(completedEpisodeProgress('current', 3599.6), { mediaId: 'current', positionSeconds: 3600, durationSeconds: 3600 });
  assert.equal(nextEpisodePath('episode / 2'), '/watch/episode%20%2F%202');
  const calls = [];
  await completeAndOpenNext('current', 'next', 1200, async (progress) => { calls.push(['save', progress]); return true; }, (path) => calls.push(['navigate', path]));
  assert.deepEqual(calls, [
    ['save', { mediaId: 'current', positionSeconds: 1200, durationSeconds: 1200 }],
    ['navigate', '/watch/next'],
  ]);
});

test('a failed progress save never opens the next episode', async () => {
  const navigations = [];
  await assert.rejects(completeAndOpenNext('current', 'next', 1200, async () => false, (path) => navigations.push(path)), /сохранить/);
  assert.deepEqual(navigations, []);
  assert.throws(() => completedEpisodeProgress('current', Number.NaN));
  assert.throws(() => nextEpisodePath(''));
});

test('next episode swaps the source in place and preserves the fullscreen element', async () => {
  let navigationFinished = false;
  await completeAndOpenNext('current', 'next', 1200, async () => true, async () => { await Promise.resolve(); navigationFinished = true; });
  assert.equal(navigationFinished, true, 'completion waits for the in-player switch');
  const source = await readFile(new URL('../app/watch/[mediaId]/video-player.tsx', import.meta.url), 'utf8');
  assert.match(source, /loadPlaybackSource\(video, nextPlayback, nextState/);
  assert.match(source, /replaceAdaptiveVideoSource\(video, playbackUrl\(nextPlayback, requestedQuality\)/);
  assert.match(source, /nextState = \{ \.\.\.previousState, position: 0, playing: true, tracks: \[\] \}/);
  assert.match(source, /\[initialSource\] = useState\(\(\) => initialPlayback\.adaptive \? undefined : playbackUrl\(initialPlayback\)\)/);
  assert.match(source, /src=\{initialSource\}/);
  assert.doesNotMatch(source, /src=\{sourceUrl\('original'\)\}/);
  assert.match(source, /`Сезон \$\{media\.seasonNumber \?\? 1\}`/);
  assert.match(source, /`Серия \$\{media\.episodeNumber\}`/);
  assert.match(source, /window\.history\.pushState/);
  assert.doesNotMatch(source, /window\.location\.(?:assign|replace)|router\.push/);
});
