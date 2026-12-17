import assert from 'node:assert/strict';
import test from 'node:test';
import { bufferWindow, BUFFER_BYTES, FRAGMENT_IDLE_MS, idleAwareFragmentLoader, resilientHlsConfig, monitorHls } from '../lib/hls-resilience.ts';

test('buffer aims at 75–90 seconds while shrinking its target for high bitrates', () => {
  assert.deepEqual(bufferWindow(1000000), { maxBufferLength: 75, maxMaxBufferLength: 90 });
  const heavy = bufferWindow(12000000);
  assert.ok(heavy.maxMaxBufferLength * 12000000 / 8 <= BUFFER_BYTES);
});

test('stalled fragment times out once, but ongoing byte progress and explicit abort are respected', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  let callbacks; let aborted = 0; let timeouts = 0; let cancels = 0;
  class Base {
    stats = { loaded: 0 }; context = null;
    load(context, config, cb) { this.context = context; callbacks = cb; }
    abort() { aborted++; callbacks.onAbort(this.stats, this.context, null); }
    destroy() { this.abort(); }
  }
  const FragmentLoader = idleAwareFragmentLoader(Base);
  const loader = new FragmentLoader({});
  const cb = { onTimeout: () => timeouts++, onAbort: () => cancels++, onSuccess() {}, onError() {} };
  loader.load({ url: '/fragment' }, {}, cb);
  for (let n = 0; n < 20; n++) { loader.stats.loaded++; t.mock.timers.tick(1000); }
  assert.equal(timeouts, 0);
  t.mock.timers.tick(FRAGMENT_IDLE_MS);
  assert.equal(timeouts, 1); assert.equal(aborted, 1); assert.equal(cancels, 0);
  t.mock.timers.tick(FRAGMENT_IDLE_MS * 2); assert.equal(timeouts, 1);
  loader.load({ url: '/second' }, {}, cb); loader.abort();
  t.mock.timers.tick(FRAGMENT_IDLE_MS * 2);
  assert.equal(timeouts, 1); assert.equal(cancels, 1);
});

test('success cleans watchdog and retries have finite budgets with a light start', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  class Base { stats = { loaded: 0 }; load(context, config, cb) { cb.onSuccess({}, this.stats, context, null); } }
  const Loader = idleAwareFragmentLoader(Base); let count = 0;
  new Loader({}).load({}, {}, { onSuccess: () => count++, onTimeout: () => assert.fail('completed request timed out') });
  t.mock.timers.tick(60000); assert.equal(count, 1);
  const config = resilientHlsConfig({ DefaultConfig: { loader: Base } });
  assert.equal(config.startLevel, 0); assert.equal(config.fragLoadPolicy.default.timeoutRetry.maxNumRetry, 3);
});

test('timeouts lower only automatic quality and exhausted retries become visible errors', () => {
  const handlers = {};
  const Hls = { Events: { LEVEL_SWITCHED: 'level', ERROR: 'error' }, ErrorDetails: { FRAG_LOAD_TIMEOUT: 'timeout', FRAG_LOAD_ERROR: 'loadError' } };
  const hls = { on: (event, cb) => handlers[event] = cb, levels: [{}, {}, {}], autoLevelEnabled: true, stopLoad: () => stopped++, config: {} };
  let stopped = 0; let message;
  monitorHls(hls, Hls, text => message = text);
  handlers.error('', { fatal: false, details: 'timeout', frag: { level: 2 } });
  assert.equal(hls.nextAutoLevel, 1);
  hls.autoLevelEnabled = false; hls.nextAutoLevel = 2;
  handlers.error('', { fatal: false, details: 'timeout', frag: { level: 2 } });
  assert.equal(hls.nextAutoLevel, 2);
  handlers.error('', { fatal: true });
  assert.equal(stopped, 1); assert.match(message, /повторите/);
});
