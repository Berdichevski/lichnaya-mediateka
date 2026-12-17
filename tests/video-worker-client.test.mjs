import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { VideoWorkerClient } from '../lib/video-worker-client.ts';

const originalWorker = globalThis.Worker;
afterEach(() => { globalThis.Worker = originalWorker; });
class WorkerStub {
  static instances = [];
  constructor() { WorkerStub.instances.push(this); queueMicrotask(() => this.onmessage({ data: { id: 0, type: 'READY' } })); }
  terminate() { this.stopped = true; }
  postMessage(message) {
    if (message.type === 'LOAD') queueMicrotask(() => this.onmessage({ data: { id: message.id, type: 'LOAD', data: true } }));
  }
}
const config = { classWorkerURL: 'https://renflix.test/worker.js', coreURL: 'https://renflix.test/core.js', wasmManifestURL: 'https://renflix.test/manifest.json' };

test('worker crash rejects all pending work and makes cleanup immediately retryable', async () => {
  globalThis.Worker = WorkerStub;
  const client = new VideoWorkerClient();
  await client.load(config, { signal: new AbortController().signal, timeout: 1000 });
  const work = client.exec(['-version']);
  const cleanup = client.deleteFile('/output');
  const checks = [assert.rejects(work, /injected crash/), assert.rejects(cleanup, /injected crash/)];
  WorkerStub.instances.at(-1).onerror({ message: 'injected crash', preventDefault() {} });
  await Promise.all(checks);
  assert.equal(client.loaded, false); assert.equal(WorkerStub.instances.at(-1).stopped, true);
  await assert.rejects(client.unmount('/input'), /не запущен/);
  await client.load(config, { signal: new AbortController().signal, timeout: 1000 });
  assert.equal(client.loaded, true);
  client.terminate();
});

test('abort during load terminates the worker and rejects load without a timeout wait', async () => {
  globalThis.Worker = class extends WorkerStub { postMessage() {} };
  const client = new VideoWorkerClient();
  const controller = new AbortController();
  const load = client.load(config, { signal: controller.signal, timeout: 1000 });
  controller.abort();
  await assert.rejects(load, { name: 'AbortError' });
  assert.equal(client.loaded, false); assert.equal(WorkerStub.instances.at(-1).stopped, true);
});

test('message deserialization failure and load timeout never strand promises', async () => {
  globalThis.Worker = class extends WorkerStub { postMessage() {} };
  const client = new VideoWorkerClient();
  const load = client.load(config, { signal: new AbortController().signal, timeout: 1000 });
  WorkerStub.instances.at(-1).onmessageerror();
  await assert.rejects(load, /Нарушена связь/);
  await assert.rejects(client.load(config, { signal: new AbortController().signal, timeout: 5 }), /перестал отвечать/);
  assert.equal(client.loaded, false);
});

test('repeated logs and unchanged timestamps do not conceal a stalled encode', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.Worker = WorkerStub;
  const client = new VideoWorkerClient();
  await client.load(config, { signal: new AbortController().signal, timeout: 1000 });
  const work = client.exec(['encode'], 100);
  const rejected = assert.rejects(work, /перестал отвечать/);
  const worker = WorkerStub.instances.at(-1);
  t.mock.timers.tick(90);
  worker.onmessage({ data: { type: 'PROGRESS', data: { time: 1000 } } });
  t.mock.timers.tick(90);
  assert.equal(client.loaded, true);
  worker.onmessage({ data: { type: 'LOG', data: { message: 'still waiting' } } });
  worker.onmessage({ data: { type: 'PROGRESS', data: { time: 1000 } } });
  t.mock.timers.tick(11);
  await rejected;
  assert.equal(client.loaded, false);
});
