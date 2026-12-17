import assert from 'node:assert/strict';
import test from 'node:test';
import { pbkdf2Sync } from 'node:crypto';
import { safeReturnPath, readLimitedBytes, readLimitedForm } from '../lib/request-security.ts';
import { canonicalKinopoiskUrl, fetchMetadataText } from '../lib/metadata-fetch.ts';
import { createPasswordHash, verifyPassword } from '../lib/passwords.ts';
import { MIN_PASSWORD_LENGTH, validateCredentials } from '../lib/credentials.ts';

test('return paths cannot become an external URL', () => {
  for (const value of ['//evil.example', '/\\evil.example', '/\n/evil.example', 'https://evil.example', 'javascript:alert(1)', '', undefined, {}, '/'.repeat(3000)]) assert.equal(safeReturnPath(value), '/');
  for (const path of ['/', '/watch/123', '/studio?tab=files#progress', '/%5cevil.example']) assert.equal(new URL(safeReturnPath(path), 'https://renflix.invalid').origin, 'https://renflix.invalid');
  assert.equal(safeReturnPath('/watch/123?episode=2#player'), '/watch/123?episode=2#player');
});

test('new password policy does not invalidate existing six-character passwords', async () => {
  assert.equal(MIN_PASSWORD_LENGTH, 15);
  assert.notEqual(validateCredentials('user@example.test', 'short6'), null);
  assert.equal(validateCredentials('user@example.test', 'a long passphrase for RenFlix'), null);
  const salt = 'AAAAAAAAAAAAAAAAAAAAAA';
  const legacy = `${salt}.${pbkdf2Sync('short6', salt, 100000, 32, 'sha256').toString('base64url')}`;
  assert.equal(await verifyPassword('short6', legacy), true);
  assert.equal(await verifyPassword('incorrect', legacy), false);
  assert.equal(await verifyPassword('anything', 'corrupt'), false);
  const created = await createPasswordHash('a long passphrase for RenFlix');
  assert.equal(await verifyPassword('a long passphrase for RenFlix', created), true);
  assert.notEqual(created, await createPasswordHash('a long passphrase for RenFlix'));
});

test('metadata URLs are restricted and stripped of arbitrary query parameters', () => {
  assert.deepEqual(canonicalKinopoiskUrl('https://kinopoisk.ru/film/123/?redirect=https://evil.example#x'), { filmId: '123', sourceUrl: 'https://www.kinopoisk.ru/film/123/' });
  assert.equal(canonicalKinopoiskUrl('https://www.kinopoisk.ru/series/234/').sourceUrl, 'https://www.kinopoisk.ru/series/234/');
  for (const url of ['https://evil.example/film/123/', 'http://kinopoisk.ru/film/123/', 'https://sub.kinopoisk.ru/film/123/', 'https://kinopoisk.ru:444/film/123/', 'https://user:pass@kinopoisk.ru/film/123/', 'https://kinopoisk.ru/redirect/film/123/', 'https://127.0.0.1/film/123/', 'https://kinopoisk.ru/film/123/elsewhere', 'https://kinopoisk.ru/film/%31/', 'bad']) assert.throws(() => canonicalKinopoiskUrl(url));
});

test('metadata fetch refuses redirects and unknown hosts without following them', async () => {
  let calls = 0;
  const fetcher = async (_url, init) => { calls++; assert.equal(init.redirect, 'manual'); return new Response('', { status: 302, headers: { Location: 'http://127.0.0.1/private' } }); };
  assert.equal(await fetchMetadataText('https://www.kinopoisk.ru/film/123/', {}, { fetcher }), null);
  assert.equal(calls, 1);
  await assert.rejects(fetchMetadataText('https://evil.example/', {}, { fetcher }));
  assert.equal(calls, 1);
});

test('metadata fetch bounds both response size and time', async () => {
  await assert.rejects(fetchMetadataText('https://www.kinopoisk.ru/film/123/', {}, { maxBytes: 20, fetcher: async () => new Response('a'.repeat(21)) }), (error) => error.status === 413);
  const fetcher = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('timed out')), { once: true }));
  await assert.rejects(fetchMetadataText('https://www.kinopoisk.ru/film/123/', {}, { timeoutMs: 10, fetcher }), /timed out/);
  assert.equal(await fetchMetadataText('https://www.kinopoisk.ru/film/123/', {}, { fetcher: async () => new Response('metadata') }), 'metadata');
});

test('oversized declared responses are canceled before reading', async () => {
  let canceled = false;
  const body = new ReadableStream({ cancel() { canceled = true; } });
  await assert.rejects(readLimitedBytes(new Response(body, { headers: { 'Content-Length': '1000' } }), 100), (error) => error.status === 413);
  assert.equal(canceled, true);
});

test('multipart limits apply even without Content-Length', async () => {
  const form = new FormData(); form.set('name', 'Episode'); form.set('subtitles', new File(['WEBVTT'], 'test.vtt'));
  const parsed = await readLimitedForm(new Request('https://renflix.example/api/library', { method: 'POST', body: form }));
  assert.equal(parsed.get('name'), 'Episode'); assert.equal(parsed.get('subtitles').size, 6);
  let canceled = false;
  const stream = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(1024 ** 2)); }, cancel() { canceled = true; } });
  const oversized = new Request('https://renflix.example/api/library', { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=x' }, body: stream, duplex: 'half' });
  await assert.rejects(readLimitedForm(oversized), (error) => error.status === 413);
  assert.equal(canceled, true);
});
