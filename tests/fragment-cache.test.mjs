import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { fragmentCacheKey, readCachedFragment, storeCachedFragment, MAX_CACHED_FRAGMENT, privateMediaHeaders } from '../lib/fragment-cache.ts';

test('cache keys distinguish files, ranges and sites without exposing file keys', async () => {
  const key = await fragmentCacheKey('https://renflix.test', 'private-key', 10, 20);
  assert.ok(!key.url.includes('private-key'));
  for (const args of [['other', 10, 20], ['private-key', 11, 20], ['private-key', 10, 21]]) {
    assert.notEqual(key.url, (await fragmentCacheKey('https://renflix.test', ...args)).url);
  }
});

test('internal 200 fragment is reused, public response stays non-cacheable; storage failures are optional', async () => {
  const saved = new Map();
  const cache = { put: async (key, value) => saved.set(key.url, value), match: async key => saved.get(key.url)?.clone() };
  const miss = await readCachedFragment(cache, 'https://renflix.test', 'file', 10, 4);
  assert.equal(miss.response, undefined);
  await storeCachedFragment(cache, miss.key, new Response('test', { status: 206 }), 4);
  const hit = await readCachedFragment(cache, 'https://renflix.test', 'file', 10, 4);
  assert.equal(hit.response.status, 200); assert.equal(await hit.response.text(), 'test');
  assert.match(privateMediaHeaders['Cache-Control'], /private, no-store/);
  assert.equal((await readCachedFragment(cache, 'https://renflix.test', 'file', 10, MAX_CACHED_FRAGMENT + 1)).key, null);
  assert.equal((await readCachedFragment({ match: async () => { throw Error('cache offline'); } }, 'https://renflix.test', 'file', 0, 4)).response, undefined);
});

test('the HLS route rejects signed-out and deleted media before any cache access', async () => {
  let user = null; let reads = 0;
  globalThis.__fragmentRouteTest = {
    NextResponse: Response, getCurrentUser: async () => user, validUploadId: () => true,
    readMedia: async () => { reads++; return null; },
    readCachedFragment: () => assert.fail('cache lookup before access checks'),
  };
  let code = ts.transpileModule(await readFile(new URL('../app/api/hls/[mediaId]/[asset]/route.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText.replace(/^import[^\n]+;$/gm, '');
  code = 'const { NextResponse, getCurrentUser, validUploadId, readMedia, readCachedFragment } = globalThis.__fragmentRouteTest;\n' + code;
  const { GET } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  const req = new Request('https://renflix.test/api/hls/id/video.mp4');
  const ctx = { params: Promise.resolve({ mediaId: 'id', asset: 'video.mp4' }) };
  assert.equal((await GET(req, ctx)).status, 401); assert.equal(reads, 0);
  user = { id: 'user' };
  assert.equal((await GET(req, ctx)).status, 404); assert.equal(reads, 1);
  delete globalThis.__fragmentRouteTest;
});
