import assert from 'node:assert/strict';
import test from 'node:test';
import { JOB_STALE_MS, matchRetryFiles, parseProcessingFiles, visibleJobState } from '../lib/processing.ts';
import { readFile } from 'node:fs/promises';

const processingUpdateSource = await readFile(new URL('../app/api/processing/[jobId]/route.ts', import.meta.url), 'utf8');
const processingCompleteSource = await readFile(new URL('../app/api/processing/[jobId]/complete/route.ts', import.meta.url), 'utf8');
const processingCollectionSource = await readFile(new URL('../app/api/processing/route.ts', import.meta.url), 'utf8');
const publisherSource = await readFile(new URL('../lib/publish-processing.ts', import.meta.url), 'utf8');

test('processing manifests validate bounded video identities and explicit episode slots', () => {
  const files = parseProcessingFiles(JSON.stringify([
    { name: 's01e01.avi', size: 100, seasonNumber: 1, episodeNumber: 1, episodeTitle: 'Pilot' },
    { name: 's01e02.mp4', size: 200, seasonNumber: 1, episodeNumber: 2 },
  ]), 'series');
  assert.deepEqual(files.map(({ name, seasonNumber, episodeNumber, episodeTitle }) => ({ name, seasonNumber, episodeNumber, episodeTitle })), [
    { name: 's01e01.avi', seasonNumber: 1, episodeNumber: 1, episodeTitle: 'Pilot' },
    { name: 's01e02.mp4', seasonNumber: 1, episodeNumber: 2, episodeTitle: 'Серия 2' },
  ]);
  assert.throws(() => parseProcessingFiles(JSON.stringify([{ name: 'bad.exe', size: 2 }]), 'film'), /не поддерживается/);
  assert.throws(() => parseProcessingFiles(JSON.stringify([{ name: 'a.mp4', size: 2, seasonNumber: 1, episodeNumber: 1 }, { name: 'b.mp4', size: 2, seasonNumber: 1, episodeNumber: 1 }]), 'series'), /не должны повторяться/);
  const largeBatch = Array.from({ length: 130 }, (_, index) => ({ name: `Show.S02E${String(index + 1).padStart(3, '0')}.mkv`, size: index + 1, seasonNumber: 2, episodeNumber: index + 1 }));
  assert.equal(parseProcessingFiles(JSON.stringify(largeBatch), 'series').length, 130);
  assert.throws(() => parseProcessingFiles(JSON.stringify([...largeBatch, { name: 'extra.mkv', size: 200, seasonNumber: 2, episodeNumber: 131 }]), 'series'));
});

test('stale client jobs become interrupted without changing persisted state', () => {
  assert.equal(visibleJobState('converting', Date.now() - JOB_STALE_MS - 1), 'interrupted');
  assert.equal(visibleJobState('converting', Date.now() - JOB_STALE_MS + 1), 'converting');
  assert.equal(visibleJobState('done', 0), 'done');
});

test('retry matches missing source files by name and byte size, never picker order', () => {
  const expected = [{ name: 'one.avi', size: 3 }, { name: 'two.avi', size: 4 }];
  const files = [new File(['1234'], 'two.avi'), new File(['123'], 'one.avi')];
  const result = matchRetryFiles(expected, files, [null, null]);
  assert.deepEqual(result.map((file) => file?.name), ['one.avi', 'two.avi']);
  assert.throws(() => matchRetryFiles(expected, [new File(['x'], 'one.avi')], [null, null]), /one\.avi/);
  assert.equal(matchRetryFiles(expected, files, ['already-uploaded', null])[0], null);
});

test('each completed episode is published while the rest of the season keeps processing', () => {
  assert.match(processingUpdateSource, /publishProcessingFiles\(await getJob[^\n]+\[index\]/);
  assert.match(processingUpdateSource, /completedIndexes/);
  assert.match(processingUpdateSource, /state = 'used'/);
  assert.match(publisherSource, /INSERT OR IGNORE INTO media/);
  assert.match(publisherSource, /UPDATE uploads SET state = 'used'/);
  assert.match(publisherSource, /assertEpisodeSlotsAvailable/);
  assert.match(processingCompleteSource, /publishProcessingFiles/);
  assert.match(processingCompleteSource, /SELECT COUNT\(\*\) FROM media/);
  assert.match(processingCollectionSource, /has_unpublished/);
  assert.match(processingCollectionSource, /publishProcessingFiles\(row, indexes/);
});

test('partial recovery preserves missing slots and rejects unrelated or already-published input', () => {
  const expected = [{ name: 'one.avi', size: 3 }, { name: 'two.avi', size: 4 }, { name: 'three.avi', size: 5 }];
  const selected = new File(['1234'], 'two.avi');
  assert.deepEqual(matchRetryFiles(expected, [selected], ['published', null, null], true), [null, selected, null]);
  assert.throws(() => matchRetryFiles(expected, [new File(['123'], 'one.avi')], ['published', null, null], true), /хотя бы один/);
  assert.throws(() => matchRetryFiles(expected, [new File(['wrong'], 'two.avi')], ['published', null, null], true), /хотя бы один/);
});
