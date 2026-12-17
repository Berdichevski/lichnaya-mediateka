import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ensureSchema } from '@/lib/server';
import { isAdminIdentity } from '@/lib/admin-access';
export { createPasswordHash, verifyPassword, DUMMY_PASSWORD_HASH } from '@/lib/passwords';
export { normalizeEmail, validateCredentials } from '@/lib/credentials';

export type AppUser = {
  userId: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
};

export const SESSION_COOKIE = 'renflix_session';
export const SESSION_MAX_AGE = 60 * 60 * 24 * 30;

const encoder = new TextEncoder();

function bytesToBase64Url(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function digest(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return bytesToBase64Url(new Uint8Array(hash));
}

export async function createSession(userId: string) {
  const runtime = await ensureSchema();
  const tokenBytes = new Uint8Array(32);
  crypto.getRandomValues(tokenBytes);
  const token = bytesToBase64Url(tokenBytes);
  const now = Date.now();
  await runtime.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?1, ?2, ?3, ?4)')
    .bind(await digest(token), userId, now + SESSION_MAX_AGE * 1000, now)
    .run();
  return token;
}

export async function getCurrentUser(): Promise<AppUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;

  const runtime = await ensureSchema();
  const row = await runtime.DB.prepare(`
    SELECT u.id, u.email, u.display_name, s.expires_at
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?1
  `).bind(await digest(token)).first<Record<string, unknown>>();
  if (!row || Number(row.expires_at) <= Date.now()) return null;

  const identity = { userId: String(row.id), email: String(row.email), displayName: String(row.display_name) };
  return { ...identity, isAdmin: isAdminIdentity(identity, runtime.RENFLIX_ADMIN_USER_ID, runtime.RENFLIX_ADMIN_EMAIL) };
}

export async function requireCurrentUser(returnTo = '/') {
  const user = await getCurrentUser();
  if (!user) redirect(`/auth?return_to=${encodeURIComponent(returnTo)}`);
  return user;
}

export function setSessionCookie(response: Response, token: string, secure: boolean) {
  const headers = response.headers;
  const existing = headers.get('Set-Cookie');
  const cookie = `${SESSION_COOKIE}=${encodeURIComponent(token)}; Max-Age=${SESSION_MAX_AGE}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  headers.set('Set-Cookie', existing ? `${existing}, ${cookie}` : cookie);
}

export function clearSessionCookie(response: Response, secure: boolean) {
  response.headers.set('Set-Cookie', `${SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}

export async function deleteCurrentSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (!token) return;
  const runtime = await ensureSchema();
  await runtime.DB.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(await digest(token)).run();
}

export function randomUserId() {
  return crypto.randomUUID();
}
