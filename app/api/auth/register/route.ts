import { NextResponse } from 'next/server';
import { createPasswordHash, createSession, normalizeEmail, randomUserId, setSessionCookie, validateCredentials } from '@/app/own-auth';
import { ensureSchema } from '@/lib/server';
import { env } from 'cloudflare:workers';
import { invitationConfigured, validInviteCode } from '@/lib/invitation';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { registrationRetryAfter } from '@/lib/registration-limits';
import { recordEvent, recordPresence } from '@/lib/activity';

export const runtime = 'edge';

export async function POST(request: Request) {
  try {
    if (!invitationConfigured(env.REGISTRATION_INVITE_HASH)) return NextResponse.json({ error: 'Регистрация временно закрыта. Обратитесь к владельцу RenFlix.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    const body = await readJsonBody(request);
    const retryAfter = await registrationRetryAfter(request);
    if (retryAfter) return NextResponse.json({ error: 'Слишком много попыток регистрации. Попробуйте через 15 минут.' }, { status: 429, headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' } });
    if (!await validInviteCode(body.inviteCode, env.REGISTRATION_INVITE_HASH)) return NextResponse.json({ error: 'Неверный пригласительный код. Получите код у владельца RenFlix.' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
    const email = normalizeEmail(typeof body.email === 'string' ? body.email : '');
    const password = typeof body.password === 'string' ? body.password : '';
    if (email.length > 254 || password.length > 256) return NextResponse.json({ error: 'Email или пароль слишком длинный.' }, { status: 400 });
    const displayName = String(body.displayName ?? '').trim().slice(0, 80) || email.split('@')[0];
    const validationError = validateCredentials(email, password);
    if (validationError) return NextResponse.json({ error: validationError }, { status: 400 });

    const runtime = await ensureSchema();
    const existing = await runtime.DB.prepare('SELECT id FROM users WHERE email = ?1').bind(email).first();
    if (existing) return NextResponse.json({ error: 'Пользователь с таким email уже зарегистрирован.' }, { status: 409 });

    const userId = randomUserId();
    await runtime.DB.prepare('INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(userId, email, displayName, await createPasswordHash(password), Date.now())
      .run();
    const token = await createSession(userId);
    await recordEvent(userId, 'register');
    await recordPresence(userId, 'auth').catch(() => undefined);
    const response = NextResponse.json({ user: { userId, email, displayName } }, { status: 201 });
    response.headers.set('Cache-Control', 'no-store');
    setSessionCookie(response, token, new URL(request.url).protocol === 'https:');
    return response;
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('registration failed', error);
    return NextResponse.json({ error: 'Не удалось создать аккаунт.' }, { status: 500 });
  }
}
