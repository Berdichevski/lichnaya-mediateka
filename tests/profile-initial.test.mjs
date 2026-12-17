import test from 'node:test';
import assert from 'node:assert/strict';
import { profileInitial } from '../lib/profile-initial.ts';

test('profile avatar uses the current name, uppercased and without leading spaces', () => {
  assert.equal(profileInitial('Анна'), 'А');
  assert.equal(profileInitial('  борис Петров  '), 'Б');
  assert.equal(profileInitial('michael'), 'M');
  assert.equal(profileInitial('ёла'), 'Ё');
});

test('profile avatar preserves Unicode letters and uses a fallback for missing names', () => {
  assert.equal(profileInitial('e\u0301lodie'), 'É');
  assert.equal(profileInitial('𐐨'), '𐐀');
  assert.equal(profileInitial('  ', 'alice@example.com'), 'A');
  assert.equal(profileInitial('', ''), '?');
});
