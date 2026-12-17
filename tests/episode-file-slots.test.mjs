import test from 'node:test';
import assert from 'node:assert/strict';
import { episodeSlotFromFile, planEpisodeFiles } from '../lib/episode-file-slots.ts';

const file = (name, webkitRelativePath = '') => ({ name, webkitRelativePath });

test('season and episode numbers are read from common release names and season folders', () => {
  assert.deepEqual(episodeSlotFromFile(file('Show.S02E07.mkv')), { seasonNumber: 2, episodeNumber: 7 });
  assert.deepEqual(episodeSlotFromFile(file('show.3x09.avi')), { seasonNumber: 3, episodeNumber: 9 });
  assert.deepEqual(episodeSlotFromFile(file('Серия 04.mkv', 'Сериал/Сезон 5/Серия 04.mkv')), { seasonNumber: 5, episodeNumber: 4 });
  assert.deepEqual(episodeSlotFromFile(file('episode-12.mp4', 'Show/Season 6/episode-12.mp4')), { seasonNumber: 6, episodeNumber: 12 });
});

test('one selection can plan several seasons while unnumbered files fill each season independently', () => {
  const planned = planEpisodeFiles([
    file('02.mkv', 'Show/Season 2/02.mkv'),
    file('01.mkv', 'Show/Season 1/01.mkv'),
    file('Show.S03E04.mkv'),
    file('03.mkv', 'Show/Season 1/03.mkv'),
  ], 1, 5);
  assert.deepEqual(planned.map(({ seasonNumber, episodeNumber, file }) => [seasonNumber, episodeNumber, file.name]), [
    [1, 5, '01.mkv'],
    [1, 6, '03.mkv'],
    [2, 1, '02.mkv'],
    [3, 4, 'Show.S03E04.mkv'],
  ]);
});

test('existing episodes and the chosen first number are respected for fallback numbering', () => {
  const planned = planEpisodeFiles([file('next-a.mkv'), file('next-b.mkv')], 2, 8, [{ seasonNumber: 2, episodeNumber: 9 }]);
  assert.deepEqual(planned.map(({ seasonNumber, episodeNumber }) => [seasonNumber, episodeNumber]), [[2, 10], [2, 11]]);
});

test('a 130-file batch is distributed by SxxExx markers across seasons', () => {
  const files = Array.from({ length: 130 }, (_, index) => {
    const season = Math.floor(index / 26) + 1;
    const episode = index % 26 + 1;
    return file(`Show.S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}.mkv`);
  });
  const planned = planEpisodeFiles(files, 1, 1);
  assert.equal(planned.length, 130);
  assert.deepEqual([planned[0].seasonNumber, planned[0].episodeNumber], [1, 1]);
  assert.deepEqual([planned[129].seasonNumber, planned[129].episodeNumber], [5, 26]);
});
