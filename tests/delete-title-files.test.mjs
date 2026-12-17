import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteTitleFiles } from '../lib/delete-title-files.ts';

const id = '7d285ec5-0690-4490-bd8d-c8c213973b46';
const prefix = `posters/${id}/`;

test('title deletion follows every page and includes old covers without listing the whole bucket', async () => {
  const calls = [];
  const deleted = [];
  const pages = [
    { objects: [{ key: prefix + 'old.png' }], truncated: true, cursor: 'next' },
    { objects: [], truncated: true, cursor: 'last' },
    { objects: [{ key: prefix + 'new.png' }], truncated: false },
  ];
  const bucket = {
    list: async (options) => { calls.push(options); assert.equal(deleted.length, 1); return pages.shift(); },
    delete: async (keys) => { deleted.push(keys); },
  };
  await deleteTitleFiles(bucket, ['media/video.mp4', 'media/video.mp4'], [prefix, prefix]);
  assert.deepEqual(deleted, [['media/video.mp4'], [prefix + 'old.png', prefix + 'new.png']]);
  assert.deepEqual(calls, [
    { prefix, limit: 1000 }, { prefix, limit: 1000, cursor: 'next' }, { prefix, limit: 1000, cursor: 'last' },
  ]);
});

test('all deletion targets are validated before the first destructive operation', async () => {
  const bucket = { list: async () => assert.fail('Unexpected list'), delete: async () => assert.fail('Unexpected delete') };
  for (const unsafe of ['', 'media/', 'posters/', 'posters/../../', `subtitles/${id}`, `posters/${id}/nested/`]) {
    await assert.rejects(() => deleteTitleFiles(bucket, ['media/safe.mp4'], [unsafe]), /Unsafe/);
  }
  for (const unsafe of ['', null, 'unrelated/key']) await assert.rejects(() => deleteTitleFiles(bucket, [unsafe], [prefix]), /Unsafe/);
});

test('deletion aborts on an out-of-scope object, a failed page, or a looping cursor', async () => {
  await assert.rejects(() => deleteTitleFiles({
    list: async () => ({ objects: [{ key: 'posters/another-title/cover' }], truncated: false }),
    delete: async () => assert.fail('Must not delete a foreign key'),
  }, [], [prefix]), /outside/);
  await assert.rejects(() => deleteTitleFiles({ list: async () => { throw new Error('R2 unavailable'); }, delete: async () => {} }, [], [prefix]), /unavailable/);
  await assert.rejects(() => deleteTitleFiles({ list: async () => ({ objects: [], truncated: true, cursor: 'same' }), delete: async () => {} }, [], [prefix]), /advance/);
});

test('deletion batches at most 500 exact keys and can retry after partial failure', async () => {
  const keys = Array.from({ length: 1001 }, (_, index) => `media/${index}.mp4`);
  const remaining = new Set(keys);
  let fail = true;
  let calls = 0;
  const bucket = {
    list: async () => ({ objects: [], truncated: false }),
    delete: async (batch) => {
      assert.ok(batch.length <= 500);
      calls++;
      if (calls === 2 && fail) { fail = false; throw new Error('Transient failure'); }
      batch.forEach((key) => remaining.delete(key));
    },
  };
  await assert.rejects(() => deleteTitleFiles(bucket, keys, []), /Transient/);
  assert.equal(remaining.size, 501);
  await deleteTitleFiles(bucket, keys, []);
  assert.equal(remaining.size, 0);
  await deleteTitleFiles(bucket, keys, []);
  assert.equal(remaining.size, 0);
});
