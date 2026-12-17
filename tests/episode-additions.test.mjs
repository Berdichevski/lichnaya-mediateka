import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assertEpisodeSlotsAvailable, episodeSubtitles, nextEpisodeNumber, parseEpisodeAdditions } from '../lib/episode-additions.ts';

const episode = (overrides = {}) => ({ uploadId: randomUUID(), seasonNumber: 2, episodeNumber: 1, episodeTitle: '', ...overrides });
const parse = (items) => parseEpisodeAdditions(JSON.stringify(items));

test('new episodes retain explicit season/number and get a default or trimmed title', () => {
  const first = episode({ episodeNumber: 8 });
  const second = episode({ episodeNumber: 9, episodeTitle: '  Финал  ' });
  assert.deepEqual(parse([first, second]), [{ ...first, episodeTitle: 'Серия 8' }, { ...second, episodeTitle: 'Финал' }]);
});

test('episode batches reject missing/invalid/duplicate uploads and duplicate season numbers', () => {
  for (const raw of [null, '{}', '[', '[]', ' '.repeat(100001)]) assert.throws(() => parseEpisodeAdditions(raw));
  assert.equal(parse(Array.from({ length: 130 }, (_, index) => episode({ episodeNumber: index + 1 }))).length, 130);
  assert.throws(() => parse(Array.from({ length: 131 }, (_, index) => episode({ episodeNumber: index + 1 }))));
  const first = episode();
  assert.throws(() => parse([first, { ...first, episodeNumber: 2 }]));
  assert.throws(() => parse([first, episode()]));
  assert.throws(() => parse([episode({ uploadId: '../../file' })]));
  assert.equal(parse([first, episode({ seasonNumber: 3 })]).length, 2);
});

test('episode numbers and names are bounded and do not coerce booleans or strings', () => {
  for (const value of [0, -1, 1.5, 10001, '2', true, null]) {
    assert.throws(() => parse([episode({ seasonNumber: value })]));
    assert.throws(() => parse([episode({ episodeNumber: value })]));
  }
  assert.throws(() => parse([episode({ episodeTitle: 'x'.repeat(301) })]));
  assert.throws(() => parse([episode({ episodeTitle: {} })]));
  assert.equal(parse([episode({ seasonNumber: 10000, episodeNumber: 10000 })]).length, 1);
});

test('existing season slots stay protected, while another season can start at one', () => {
  const existing = [{ seasonNumber: 1, episodeNumber: 8 }, { seasonNumber: 2, episodeNumber: 3 }, { seasonNumber: null, episodeNumber: 9 }];
  assert.equal(nextEpisodeNumber(existing, 1), 10);
  assert.equal(nextEpisodeNumber(existing, 2), 4);
  assert.equal(nextEpisodeNumber(existing, 3), 1);
  assert.throws(() => assertEpisodeSlotsAvailable([episode({ seasonNumber: 1, episodeNumber: 8 })], existing), { status: 409 });
  assert.doesNotThrow(() => assertEpisodeSlotsAvailable([episode({ seasonNumber: 3 })], existing));
});

test('subtitles attach to explicit new upload IDs, never by file order', () => {
  const first = randomUUID(), second = randomUUID();
  const form = new FormData();
  form.set('episodes', '[]');
  form.append(`subtitles:${second}`, new File(['WEBVTT\n'], 'second.en.vtt'));
  form.append(`subtitles:${first}`, new File(['1\n'], 'first.ru.srt'));
  form.append(`subtitles:${first}`, new File(['WEBVTT\n'], 'first.en.vtt'));
  assert.deepEqual(episodeSubtitles(form, [first, second]).map(({ uploadId }) => uploadId), [second, first, first]);
  assert.throws(() => episodeSubtitles(form, [first]));
});

test('subtitle validation rejects wrong formats, foreign fields, empty or oversized files', () => {
  const id = randomUUID();
  for (const [key, file] of [
    [`subtitles:${id}`, new File(['<script/>'], 'bad.html')],
    [`subtitles:${id}`, new File([], 'empty.srt')],
    [`subtitles:${id}`, new File([new Uint8Array(2 * 1024 ** 2 + 1)], 'large.srt')],
    ['video', new File(['x'], 'a.srt')],
    [`subtitles:${id}`, 'not a file'],
  ]) {
    const form = new FormData(); form.append(key, file);
    assert.throws(() => episodeSubtitles(form, [id]));
  }
  const total = new FormData();
  for (let index = 0; index < 4; index += 1) total.append(`subtitles:${id}`, new File([new Uint8Array(2 * 1024 ** 2)], 'large.srt'));
  assert.throws(() => episodeSubtitles(total, [id]));
});
