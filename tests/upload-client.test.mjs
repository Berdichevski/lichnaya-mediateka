import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { uploadBody, uploadVideo, UploadError } from '../lib/upload-client.ts';

const originalXHR = globalThis.XMLHttpRequest;
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.XMLHttpRequest = originalXHR; globalThis.fetch = originalFetch; });

class FakeXHR {
  static requests = [];
  upload = {};
  status = 200;
  responseText = '{"ok":true}';
  open(method, url) { this.method = method; this.url = url; }
  setRequestHeader() {}
  send(body) { this.body = body; FakeXHR.requests.push(this); }
  abort() { this.onabort?.(); }
}

test('upload bar is driven by byte events, not a timer, and waits for server success', async () => {
  globalThis.XMLHttpRequest = FakeXHR;
  const progress = [];
  let done = false;
  const job = uploadBody('/test', 'PUT', new Blob(['12345678']), new AbortController().signal, (...args) => progress.push(args)).then(() => { done = true; });
  const xhr = FakeXHR.requests.at(-1);
  xhr.upload.onprogress({ loaded: 4, total: 8, lengthComputable: true });
  xhr.upload.onprogress({ loaded: 8, total: 8, lengthComputable: true });
  await Promise.resolve();
  assert.deepEqual(progress, [[4, 8], [8, 8]]);
  assert.equal(done, false);
  xhr.onload(); await job;
  assert.equal(done, true);
});

test('cancel aborts the in-flight request', async () => {
  globalThis.XMLHttpRequest = FakeXHR;
  const controller = new AbortController();
  const job = uploadBody('/test', 'PUT', new Blob(['x']), controller.signal, () => {});
  controller.abort();
  await assert.rejects(job, { name: 'AbortError' });
});

test('HTML or error responses cannot mark an upload successful', async () => {
  globalThis.XMLHttpRequest = FakeXHR;
  const job = uploadBody('/test', 'PUT', new Blob(['x']), new AbortController().signal, () => {});
  const xhr = FakeXHR.requests.at(-1);
  xhr.status = 413; xhr.responseText = '<html>Too large</html>'; xhr.onload();
  await assert.rejects(job, (error) => error instanceof UploadError && error.status === 413);
});

test('multipart progress includes completed chunks and final short chunk', async () => {
  globalThis.XMLHttpRequest = class extends FakeXHR {
    send(body) { super.send(body); queueMicrotask(() => { this.upload.onprogress({ loaded: body.size, total: body.size, lengthComputable: true }); this.onload(); }); }
  };
  let completed = false;
  globalThis.fetch = async (url) => { assert.equal(url, '/api/uploads/demo'); completed = true; return Response.json({ ok: true }); };
  const sent = [];
  await uploadVideo(new File(['1234567890'], 'file.mp4'), 'demo', 4, new AbortController().signal, (bytes) => sent.push(bytes));
  assert.deepEqual(sent, [4, 4, 8, 8, 10, 10]);
  assert.equal(completed, true);
});

test('resume sends only unacknowledged chunks and then commits', async () => {
  FakeXHR.requests = [];
  globalThis.XMLHttpRequest = class extends FakeXHR {
    send(body) { super.send(body); queueMicrotask(() => this.onload()); }
  };
  const methods = [];
  globalThis.fetch = async (_url, init) => {
    methods.push(init.method || 'GET');
    return Response.json(init.method === 'POST' ? { ok: true } : { state: 'uploading', size: 10, chunkSize: 4, parts: 2 });
  };
  const progress = [];
  await uploadVideo(new File(['0123456789'], 'file.mp4'), 'demo', 4, new AbortController().signal, (sent) => progress.push(sent), true);
  assert.deepEqual(FakeXHR.requests.map((xhr) => xhr.url), ['/api/uploads/demo?part=3']);
  assert.equal(await FakeXHR.requests[0].body.text(), '89');
  assert.deepEqual(methods, ['GET', 'POST']);
  assert.deepEqual(progress, [8, 10]);
});

test('resume after a lost completion response does not reupload ready or published bytes', async () => {
  for (const state of ['ready', 'used']) {
    FakeXHR.requests = [];
    globalThis.fetch = async (_url, init) => {
      assert.equal(init.method, undefined);
      return Response.json({ state, size: 10, chunkSize: 4, parts: 3 });
    };
    const progress = [];
    await uploadVideo(new File(['0123456789'], 'file.mp4'), 'demo', 4, new AbortController().signal, (sent) => progress.push(sent), true);
    assert.deepEqual(FakeXHR.requests, []); assert.deepEqual(progress, [10]);
  }
});

test('resume rejects a mismatched file and revoked authorization without sending bytes', async () => {
  FakeXHR.requests = [];
  globalThis.fetch = async () => Response.json({ state: 'uploading', size: 999, chunkSize: 4, parts: 1 });
  await assert.rejects(uploadVideo(new File(['0123456789'], 'file.mp4'), 'demo', 4, new AbortController().signal, () => {}, true), (error) => error.status === 409);
  globalThis.fetch = async () => Response.json({ error: 'Login required' }, { status: 401 });
  await assert.rejects(uploadVideo(new File(['0123456789'], 'file.mp4'), 'demo', 4, new AbortController().signal, () => {}, true), (error) => error.status === 401);
  assert.deepEqual(FakeXHR.requests, []);
});
