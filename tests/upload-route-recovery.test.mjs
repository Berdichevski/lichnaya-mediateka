import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

async function loadRoute(path, dependencies) {
  const symbol = `__routeRecovery${crypto.randomUUID().replaceAll('-', '')}`;
  globalThis[symbol] = dependencies;
  let source = ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  source = source.replace(/^import[^\n]+;$/gm, '');
  source = `const { ${Object.keys(dependencies).join(',')} } = globalThis[${JSON.stringify(symbol)}];\n` + source;
  const module = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  delete globalThis[symbol];
  return module;
}

test('checkpoint endpoint is owner-scoped and never exposes storage credentials', async () => {
  let user = null;
  let reads = 0;
  const route = await loadRoute('../app/api/uploads/[uploadId]/route.ts', {
    NextResponse: { json: Response.json }, getCurrentUser: async () => user, UPLOAD_CHUNK_BYTES: 4,
    readUpload: async (id, userId) => { reads++; assert.equal(userId, 'owner'); return id === 'mine' ? { state: 'uploading', size_bytes: 10, parts_json: '[{},{}]', file_key: 'secret-key', multipart_id: 'secret-id' } : null; },
  });
  const context = (id) => ({ params: Promise.resolve({ uploadId: id }) });
  assert.equal((await route.GET(new Request('https://test/api/uploads/mine'), context('mine'))).status, 401);
  assert.equal(reads, 0);
  user = { userId: 'owner' };
  assert.equal((await route.GET(new Request('https://test/api/uploads/foreign'), context('foreign'))).status, 404);
  const response = await route.GET(new Request('https://test/api/uploads/mine'), context('mine'));
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), { state: 'uploading', size: 10, parts: 2, chunkSize: 4 });
});

test('repeating file publication uses its stored manifest instead of demanding ready state again', async () => {
  let publications = 0;
  const row = { state: 'uploading', run_id: 'run', id: 'job', stream_manifests_json: '["persisted"]' };
  const route = await loadRoute('../app/api/processing/[jobId]/route.ts', {
    NextResponse: { json: Response.json }, getCurrentUser: async () => ({ userId: 'owner', isAdmin: false }),
    validUploadId: () => true, readJsonBody: async () => ({ action: 'file', runId: 'run', index: 0, uploadId: 'used-file', streamPackage: 'must not override saved metadata' }),
    takeRateLimit: async () => false, getJob: async () => row,
    ensureSchema: async () => ({ DB: { prepare() { assert.fail('A published file must not be queried as ready or written a second time'); } } }),
    isJobActive: () => true, ownedJob: () => ({ fileCount: 1, uploadIds: ['used-file'] }),
    publishProcessingFiles: async (persisted, indexes, user) => { assert.equal(persisted, row); assert.deepEqual(indexes, [0]); assert.equal(user.userId, 'owner'); publications++; },
  });
  const response = await route.PATCH(new Request('https://test/api/processing/job', { method: 'PATCH' }), { params: Promise.resolve({ jobId: 'job' }) });
  assert.equal(response.status, 200); assert.equal(publications, 1);
  assert.deepEqual((await response.json()).job.uploadIds, ['used-file']);
});
