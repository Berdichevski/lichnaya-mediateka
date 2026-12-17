'use client';

import { useState } from 'react';
import Link from 'next/link';
import { profileInitial } from '@/lib/profile-initial';
import StorageCard from './storage-card';
import ProfileLibrary from './profile-library';

type User = { displayName: string; email: string; isAdmin: boolean } | null;

export default function ProfileClient({ user }: { user: User }) {
  const [busy, setBusy] = useState(false);

  async function logout() {
    setBusy(true);
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    window.location.assign('/');
  }

  if (!user) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <Link className="brand auth-brand" href="/"><span className="brand-wordmark">RenFlix</span></Link>
          <p className="section-kicker">Профиль</p>
          <h1>Войдите в аккаунт</h1>
          <p className="auth-muted">После входа здесь будут ваш профиль и персональный прогресс просмотра.</p>
          <Link className="primary-button auth-action" href="/auth?return_to=%2Fprofile">Войти →</Link>
        </section>
      </main>
    );
  }

  return (
    <main className="profile-shell">
      <header className="studio-topbar">
        <Link className="brand" href="/"><span className="brand-wordmark">RenFlix</span></Link>
        <Link className="back-link" href="/">← Каталог</Link>
      </header>
      <section className="profile-card">
        <div className="profile-avatar">{profileInitial(user.displayName, user.email)}</div>
        <p className="section-kicker">Ваш профиль</p>
        <h1>{user.displayName}</h1>
        <p className="profile-email">{user.email}</p>
        {user.isAdmin && <Link className="profile-admin-link" href="/admin"><span>Администрирование RenFlix</span><span aria-hidden="true">↗</span><small>Пользователи, активность и вся библиотека</small></Link>}
        <StorageCard />
        <ProfileLibrary admin={user.isAdmin} />
        <div className="profile-actions">
          <Link className="primary-button" href="/studio">Открыть студию →</Link>
          <button className="secondary-button" type="button" onClick={() => void logout()} disabled={busy}>
            {busy ? 'Выходим…' : 'Выйти'}
          </button>
        </div>
        <p className="profile-privacy-note">Администратор видит посещения, запуски видео и сохранённый прогресс просмотра. Журнал событий хранится 90 дней.</p>
      </section>
    </main>
  );
}
