import assert from 'node:assert/strict';
import test from 'node:test';
import { createConversionRecovery, MultiThreadConversionError } from '../lib/conversion-recovery.ts';

test('MT failure retries the same file once in ST and keeps subsequent files in ST', async () => {
  const recover = createConversionRecovery();
  const calls = []; let fallbacks = 0;
  const signal = new AbortController().signal;
  const attempt = async (single) => { calls.push(single); if (!single) throw new MultiThreadConversionError(new Error('stalled')); return 'ready'; };
  assert.equal(await recover(false, signal, attempt, () => fallbacks++), 'ready');
  assert.equal(await recover(false, signal, attempt, () => fallbacks++), 'ready');
  assert.deepEqual(calls, [false, true, true]); assert.equal(fallbacks, 1);
});

test('successful MT stays MT; validation errors, cancellation and ST errors never retry', async () => {
  const recover = createConversionRecovery(); const signal = new AbortController().signal;
  const modes = []; const success = async (single) => { modes.push(single); return 1; };
  await recover(false, signal, success, () => assert.fail());
  await recover(false, signal, success, () => assert.fail());
  assert.deepEqual(modes, [false, false]);
  let calls = 0;
  await assert.rejects(recover(false, signal, async () => { calls++; throw new Error('invalid video'); }, () => assert.fail()), /invalid video/);
  assert.equal(calls, 1);
  const controller = new AbortController();
  await assert.rejects(recover(false, controller.signal, async () => { controller.abort(); throw new MultiThreadConversionError('stalled'); }, () => assert.fail()), /stalled/);
  await assert.rejects(recover(true, signal, async () => { throw new MultiThreadConversionError('ST failed'); }, () => assert.fail()), /ST failed/);
});

test('fallback stops after one failed ST attempt', async () => {
  const calls = []; let fallback = 0;
  await assert.rejects(createConversionRecovery()(false, new AbortController().signal, async (single) => { calls.push(single); throw new MultiThreadConversionError('failed'); }, () => fallback++), /failed/);
  assert.deepEqual(calls, [false, true]); assert.equal(fallback, 1);
});
