import { timingSafeEqual } from 'node:crypto';

const encoder = new TextEncoder();
// A public dummy value performs the same expensive derivation for unknown users.
export const DUMMY_PASSWORD_HASH = `${'A'.repeat(22)}.${'A'.repeat(43)}`;

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function derive(password: string, salt: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  // Workers caps WebCrypto PBKDF2 iterations at 100,000. Preserve existing hashes.
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: encoder.encode(salt), iterations: 100_000, hash: 'SHA-256' }, key, 256);
  return base64Url(new Uint8Array(bits));
}

export async function createPasswordHash(password: string) {
  const salt = base64Url(crypto.getRandomValues(new Uint8Array(16)));
  return `${salt}.${await derive(password, salt)}`;
}

export async function verifyPassword(password: string, stored: string) {
  const valid = /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/.test(stored);
  const [salt, expected] = (valid ? stored : DUMMY_PASSWORD_HASH).split('.');
  const actual = await derive(password, salt);
  return timingSafeEqual(encoder.encode(actual), encoder.encode(expected)) && valid;
}
