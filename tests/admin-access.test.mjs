import test from 'node:test';
import assert from 'node:assert/strict';
import { isAdminIdentity, canManageTitle } from '../lib/admin-access.ts';

const id = '015a7439-a441-498b-8e6d-6e789c75974c';
const email = 'admin@renflix.test';
test('administration requires both the pinned account ID and the exact permitted email', () => {
  assert.equal(isAdminIdentity({ userId: id, email }, id, email), true);
  assert.equal(isAdminIdentity({ userId: id, email: email.toUpperCase() }, id, email), true);
  for (const user of [null, { userId: 'another', email }, { userId: id, email: 'admin+other@renflix.test' }, { userId: id, email: 'admin@renflix.test.evil.test' }, { userId: id, email: 'viewer@renflix.test', isAdmin: true }]) assert.equal(isAdminIdentity(user, id, email), false);
  for (const setting of [undefined, '', 'true', 'administrator', ' ' + id, '00000000-0000-0000-0000-000000000000']) assert.equal(isAdminIdentity({ userId: id, email }, setting, email), false);
  assert.equal(isAdminIdentity({ userId: id, email }, id), false);
});

test('only the authenticated administrator can manage foreign or ownerless titles', () => {
  const viewer = { userId: 'viewer', isAdmin: false };
  assert.equal(canManageTitle(viewer, 'viewer'), true);
  assert.equal(canManageTitle(viewer, 'other'), false);
  assert.equal(canManageTitle(viewer, null), false);
  assert.equal(canManageTitle({ userId: id, isAdmin: true }, 'other'), true);
  assert.equal(canManageTitle({ userId: id, isAdmin: true }, null), true);
});
