import test from 'node:test';
import assert from 'node:assert/strict';
import { formatStorageBytes, readStorageUsage, storageCapacity } from '../lib/storage-usage.ts';

test('storage usage sums actual objects across every page, including pages with fewer than 1000 objects', async () => {
  const calls = [];
  const pages = [
    { objects: [{ size: 6_370_000_000 }, { size: 200 }], truncated: true, cursor: 'next' },
    { objects: [], truncated: true, cursor: 'last' },
    { objects: [{ size: 300 }], truncated: false },
  ];
  const start = Date.now();
  const usage = await readStorageUsage({ list: async (options) => { calls.push(options); return pages.shift(); } }, '10000000000');
  assert.deepEqual(calls, [{ limit: 1000 }, { limit: 1000, cursor: 'next' }, { limit: 1000, cursor: 'last' }]);
  assert.equal(usage.usedBytes, 6_370_000_500);
  assert.equal(usage.objectCount, 3);
  assert.equal(usage.capacityBytes, 10_000_000_000);
  assert.equal(usage.availableBytes, 3_629_999_500);
  assert.ok(Math.abs(usage.percentUsed - 63.700005) < 1e-9);
  assert.ok(usage.checkedAt >= start);
});

test('missing capacity stays unknown; an empty bucket is a real zero, not an error', async () => {
  const usage = await readStorageUsage({ list: async () => ({ objects: [], truncated: false }) });
  assert.equal(usage.usedBytes, 0);
  assert.equal(usage.objectCount, 0);
  assert.equal(usage.capacityBytes, null);
  assert.equal(usage.availableBytes, null);
  assert.equal(usage.percentUsed, null);
  for (const invalid of [undefined, '', '0', '-1', 'Infinity', 'NaN', '10 GB', '1.5', '1e10', '9007199254740992']) assert.equal(storageCapacity(invalid), null);
  assert.equal(storageCapacity(' 1000 '), 1000);
});

test('over-capacity usage keeps the actual byte count and never produces negative free space', async () => {
  const usage = await readStorageUsage({ list: async () => ({ objects: [{ size: 1200 }], truncated: false }) }, '1000');
  assert.equal(usage.usedBytes, 1200);
  assert.equal(usage.availableBytes, 0);
  assert.equal(usage.percentUsed, 100);
});

test('failed, invalid, or looping listings never return a misleading subtotal', async () => {
  await assert.rejects(() => readStorageUsage({ list: async () => { throw new Error('unavailable'); } }), /unavailable/);
  await assert.rejects(() => readStorageUsage({ list: async () => ({ objects: [{ size: -1 }], truncated: false }) }), /size/);
  await assert.rejects(() => readStorageUsage({ list: async () => ({ objects: [{ size: Number.MAX_SAFE_INTEGER }, { size: 1 }], truncated: false }) }), /size/);
  await assert.rejects(() => readStorageUsage({ list: async () => ({ objects: [{ size: 1 }], truncated: true, cursor: 'same' }) }), /advance/);
  let page = 0;
  await assert.rejects(() => readStorageUsage({ list: async () => ({ objects: [], truncated: true, cursor: String(page++) }) }), /budget/);
});

test('storage sizes use Russian decimal GB without confusing them with GiB', () => {
  assert.equal(formatStorageBytes(6_370_000_000), '6,37 ГБ');
  assert.equal(formatStorageBytes(10_000_000_000), '10 ГБ');
  assert.equal(formatStorageBytes(1_000_000_000_000), '1 ТБ');
  assert.equal(formatStorageBytes(999), '999 Б');
  assert.equal(formatStorageBytes(0), '0 Б');
  assert.equal(formatStorageBytes(NaN), '—');
});
