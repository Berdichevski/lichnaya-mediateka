import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import ts from 'typescript';
import { isJobActive, matchRetryFiles } from '../lib/processing.ts';
import { UploadError } from '../lib/upload-client.ts';

for (const partial of [false, true]) test(`queue resumes converted bytes and publishes each file (partial=${partial})`, async () => {
  const originals = { window: globalThis.window, document: globalThis.document };
  const events = [];
  globalThis.window = { addEventListener() {}, setInterval() {}, dispatchEvent(event) { events.push(event.type); } };
  globalThis.document = { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} };
  let conversions = 0;
  let uploads = 0;
  let creates = 0;
  let commits = 0;
  let completions = 0;
  let backgroundQueued = 0;
  let backgroundRuns = 0;
  const source = new File(['source'], 'test.avi');
  const prepared = new File(['converted'], 'test.mp4');
  let job = { id: 'job', titleId: 'title', runId: 'run', state: 'queued', fileCount: 2, fileIndex: 0, files: [{ name: 'ready.avi', size: 5 }, { name: source.name, size: source.size }], uploadIds: ['previously-published', null] };
  if (partial) { job.fileCount++; job.files.push({ name: 'not-selected.avi', size: 7 }); job.uploadIds.push(null); }
  const copy = () => ({ job: structuredClone(job) });
  globalThis.__queueRecoveryTest = {
    isJobActive, matchRetryFiles, UploadError,
    prepareMediaPackage: async (file) => { assert.equal(file, source); conversions++; return { file: prepared, streamPackage: null }; },
    uploadBody: async () => copy(),
    uploadJson: async (url, options) => {
      if (url === '/api/uploads') { creates++; return { id: 'upload', chunkSize: 4 }; }
      const body = JSON.parse(options.body);
      if (url.endsWith('/complete')) { completions++; job.state = 'done'; return copy(); }
      if (body.action === 'status') Object.assign(job, body);
      if (body.action === 'restart') { job.runId = body.newRunId; job.state = 'queued'; }
      if (body.action === 'file') { commits++; job.uploadIds[body.index] = body.uploadId; }
      return copy();
    },
    uploadVideo: async (file, id, _size, _signal, progress, resume) => {
      assert.equal(file, prepared); assert.equal(id, 'upload'); uploads++;
      if (uploads === 1) { assert.equal(resume, false); throw new UploadError('Injected disconnect'); }
      assert.equal(resume, true); progress(file.size);
    },
    pauseBackgroundQualities() {},
    enqueueBackgroundQualities: () => { assert.ok(commits > 0, 'original is published before background qualities start'); backgroundQueued++; },
    runBackgroundQualityQueue: () => { backgroundRuns++; },
  };
  try {
    let code = ts.transpileModule(await readFile(new URL('../lib/processing-queue.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
    code = code.replace(/^import[^\n]+;$/gm, '').replace("await import('./convert-video')", 'globalThis.__queueRecoveryTest').replaceAll("await import('./quality-queue')", 'globalThis.__queueRecoveryTest');
    code = 'const { isJobActive, matchRetryFiles, UploadError, uploadBody, uploadJson, uploadVideo } = globalThis.__queueRecoveryTest;\n' + code;
    const queue = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64') + '#partial-' + partial);
    const waitFor = async (state) => {
      for (let attempt = 0; attempt < 100; attempt++) { if (queue.queueSnapshot()[0]?.state === state) return; await delay(10); }
      assert.fail(`Queue did not reach ${state}: ${JSON.stringify(queue.queueSnapshot())}`);
    };
    await queue.enqueueProcessing(new FormData(), [null, source], new AbortController().signal, () => {});
    await waitFor('error');
    assert.equal(queue.hasLocalFiles('job'), true);
    await queue.retryProcessing(queue.queueSnapshot()[0]);
    await waitFor(partial ? 'error' : 'done');
    assert.equal(conversions, 1); assert.equal(creates, 1); assert.equal(commits, 1); assert.equal(uploads, 2);
    assert.deepEqual(queue.queueSnapshot()[0].uploadIds, partial ? ['previously-published', 'upload', null] : ['previously-published', 'upload']);
    assert.equal(completions, partial ? 0 : 1);
    assert.equal(backgroundQueued, 1); assert.ok(backgroundRuns >= 1);
    if (partial) assert.match(queue.queueSnapshot()[0].detail, /Выбранные серии сохранены/);
    assert.ok(events.filter((name) => name === 'renflix:catalog-changed').length >= 5);
  } finally {
    globalThis.window = originals.window; globalThis.document = originals.document;
    delete globalThis.__queueRecoveryTest;
  }
});
