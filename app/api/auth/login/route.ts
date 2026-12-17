import { NextResponse } from 'next/server';
import { createSession, normalizeEmail, setSessionCookie, verifyPassword, DUMMY_PASSWORD_HASH } from '@/app/own-auth';
import { ensureSchema } from '@/lib/server';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { loginRetryAfter } from '@/lib/rate-limits';
import { recordEvent, recordPresence } from '@/lib/activity';

export const runtime = 'edge';

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const email = normalizeEmail(typeof body.email === 'string' ? body.email : '');
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || email.length > 254 || !password || password.length > 4096) return NextResponse.json({ error: 'Неверный email или пароль.' }, { status: 401 });
    const retryAfter = await loginRetryAfter(request, email);
    if (retryAfter) return NextResponse.json({ error: 'Слишком много попыток входа. Попробуйте через 15 минут.' }, { status: 429, headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' } });
    const runtime = await ensureSchema();
    const row = await runtime.DB.prepare('SELECT id, email, display_name, password_hash FROM users WHERE email = ?1').bind(email).first<Record<string, unknown>>();
    const verified = await verifyPassword(password, row ? String(row.password_hash) : DUMMY_PASSWORD_HASH);
    if (!row || !verified) {
      return NextResponse.json({ error: 'Неверный email или пароль.' }, { status: 401 });
    }
    const userId = String(row.id);
    const token = await createSession(userId);
    await recordEvent(userId, 'login');
    await recordPresence(userId, 'auth').catch(() => undefined);
    const response = NextResponse.json({ user: { userId, email: String(row.email), displayName: String(row.display_name) } });
    setSessionCookie(response, token, new URL(request.url).protocol === 'https:');
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('login failed', error);
    return NextResponse.json({ error: 'Не удалось войти.' }, { status: 500 });
  }
}
