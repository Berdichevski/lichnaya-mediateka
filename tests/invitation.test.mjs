import assert from 'node:assert/strict';
import test from 'node:test';
import { invitationConfigured, normalizeInviteCode, sha256, validInviteCode } from '../lib/invitation.ts';
import { readJsonBody as readRegistrationBody, requestOriginAllowed as registrationOriginAllowed } from '../lib/request-security.ts';

// A test fixture, never the real invitation code.
const example = 'REN-ABCD-EFGH-JKLM-NPQR';
const origin = 'https://renflix.example';
const request = (body = '{}', headers = {}) => new Request(origin + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
const status = (code) => (error) => error.status === code;

test('invite codes tolerate case and separators, but reject invalid input', () => {
  assert.equal(normalizeInviteCode(' ren-abcd-efgh-jklm-npqr '), 'RENABCDEFGHJKLMNPQR');
  for (const value of [null, undefined, {}, 1, '', 'REN-ABCD-EFGH-JKLM-NPQO', 'REN-ABCD-EFGH-JKLM-NPQI', 'x'.repeat(65), example + 'A']) assert.equal(normalizeInviteCode(value), null);
});

test('only the matching digest grants registration, missing configuration fails closed', async () => {
  const hash = await sha256(normalizeInviteCode(example));
  assert.equal(invitationConfigured(hash), true);
  assert.equal(await validInviteCode(example.toLowerCase(), hash), true);
  assert.equal(await validInviteCode(example, hash.toUpperCase()), true);
  assert.equal(await validInviteCode('REN-ABCD-EFGH-JKLM-NPQS', hash), false);
  for (const value of [null, undefined, '', 'wrong', { code: example }]) assert.equal(await validInviteCode(value, hash), false);
  for (const config of [undefined, '', '123', 'z'.repeat(64)]) {
    assert.equal(invitationConfigured(config), false);
    assert.equal(await validInviteCode(example, config), false);
  }
});

test('cross-origin registration is rejected before parsing the body', async () => {
  assert.equal(registrationOriginAllowed(request('{}', { Origin: origin })), true);
  assert.equal(registrationOriginAllowed(request()), true);
  for (const headers of [{ Origin: 'https://attacker.example' }, { Origin: 'null' }, { Origin: 'http://renflix.example' }, { Origin: origin, 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal(registrationOriginAllowed(request('{}', headers)), false);
    await assert.rejects(readRegistrationBody(request('bad json', headers)), status(403));
  }
});

test('registration accepts only a bounded JSON object', async () => {
  assert.deepEqual(await readRegistrationBody(request('{"email":"person@example.test"}', { 'Content-Type': 'application/json; charset=utf-8' })), { email: 'person@example.test' });
  for (const value of ['', 'broken', 'null', '[]', 'true', '"string"']) await assert.rejects(readRegistrationBody(request(value)), status(400));
  await assert.rejects(readRegistrationBody(request('{}', { 'Content-Type': 'text/plain' })), status(415));
  await assert.rejects(readRegistrationBody(request('{}', { 'Content-Length': '9000' })), status(413));
  await assert.rejects(readRegistrationBody(request(JSON.stringify({ data: 'x'.repeat(9000) }))), status(413));
  let canceled = false;
  const body = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(5000)); }, cancel() { canceled = true; } });
  const streamed = new Request(origin + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, duplex: 'half' });
  await assert.rejects(readRegistrationBody(streamed), status(413));
  assert.equal(canceled, true);
});
