'use client';

import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH } from '@/lib/credentials';

type User = { displayName: string; email: string } | null;

export default function AuthClient({ user, returnTo }: { user: User; returnTo: string }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  if (user) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <Link className="brand auth-brand" href="/"><span className="brand-wordmark">RenFlix</span></Link>
          <p className="section-kicker">Аккаунт</p>
          <h1>Вы уже вошли</h1>
          <p className="auth-muted">{user.displayName} · {user.email}</p>
          <Link className="primary-button auth-action" href={returnTo}>Продолжить →</Link>
          <Link className="auth-secondary" href="/profile">Открыть профиль</Link>
        </section>
      </main>
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setStatus('');
    try {
      const response = await fetch(`/api/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, displayName, ...(mode === 'register' ? { inviteCode } : {}) }),
      });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error ?? 'Не удалось выполнить вход.');
      window.location.assign(returnTo);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Не удалось выполнить вход.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <Link className="brand auth-brand" href="/"><span className="brand-wordmark">RenFlix</span></Link>
        <p className="section-kicker">Личный аккаунт</p>
        <h1>{mode === 'login' ? 'С возвращением' : 'Создать аккаунт'}</h1>
        <p className="auth-muted">{mode === 'register' ? 'Регистрация только по приглашению владельца RenFlix.' : 'Войдите, чтобы сохранять личный прогресс просмотра и продолжать на другом устройстве.'}</p>
        <div className="auth-tabs">
          <button className={mode === 'login' ? 'selected' : ''} type="button" disabled={busy} onClick={() => { setMode('login'); setStatus(''); }}>Войти</button>
          <button className={mode === 'register' ? 'selected' : ''} type="button" disabled={busy} onClick={() => { setMode('register'); setStatus(''); }}>Регистрация</button>
        </div>
        <form className="auth-form" onSubmit={submit}>
          {mode === 'register' && <label className="field"><span>Пригласительный код</span><input required name="inviteCode" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={64} value={inviteCode} onChange={(event) => setInviteCode(event.target.value)} placeholder="Код от владельца RenFlix" /></label>}
          {mode === 'register' && (
            <label className="field">
              <span>Имя</span>
              <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Как к вам обращаться" maxLength={80} />
            </label>
          )}
          <label className="field">
            <span>Email</span>
            <input required type="email" autoComplete="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" />
          </label>
          <label className="field">
            <span>Пароль</span>
            <input required type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'register' ? MIN_PASSWORD_LENGTH : 1} maxLength={mode === 'register' ? MAX_PASSWORD_LENGTH : 4096} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={mode === 'register' ? `Минимум ${MIN_PASSWORD_LENGTH} символов` : 'Ваш пароль'} />
          </label>
          <div className="auth-status" role="status">{status}</div>
          <button className="primary-button auth-action" type="submit" disabled={busy}>
            {busy ? 'Подождите…' : mode === 'login' ? 'Войти →' : 'Создать аккаунт →'}
          </button>
        </form>
        <Link className="auth-secondary" href="/">← Вернуться в каталог</Link>
      </section>
    </main>
  );
}
