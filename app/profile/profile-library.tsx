'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import PosterImage from '@/app/components/poster-image';
import type { ProfileTitle } from '@/lib/profile-library';
import { formatStorageBytes } from '@/lib/storage-usage';

export default function ProfileLibrary({ admin = false }: { admin?: boolean }) {
  const [titles, setTitles] = useState<ProfileTitle[] | null>(null);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [pending, setPending] = useState<ProfileTitle | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let disposed = false;
    let controller: AbortController | null = null;
    async function refresh() {
      if (document.visibilityState === 'hidden' || controller) return;
      controller = new AbortController();
      try {
        const response = await fetch('/api/profile/library', { cache: 'no-store', signal: controller.signal });
        const body = await response.json() as { titles?: ProfileTitle[]; error?: string };
        if (!response.ok || !body.titles) throw new Error(body.error || 'Не удалось получить список.');
        if (!disposed) { setTitles(body.titles); setError(''); }
      } catch (failure) {
        if (!disposed) setError(failure instanceof Error ? failure.message : 'Не удалось получить список.');
      } finally { controller = null; }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    const update = () => void refresh();
    window.addEventListener('renflix:catalog-changed', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      disposed = true;
      controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener('renflix:catalog-changed', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [refreshKey]);

  useEffect(() => {
    if (pending) {
      if (!dialog.current?.open) dialog.current?.showModal();
      cancelButton.current?.focus();
    } else dialog.current?.close();
  }, [pending]);

  async function remove() {
    if (!pending || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      const response = await fetch(`/api/library/${pending.id}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updatedAt: pending.updatedAt, confirmedName: pending.name }),
      });
      const body = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !body.ok) throw new Error(body.error || 'Не удалось удалить. Повторите попытку.');
      setTitles((items) => items?.filter((title) => title.id !== pending.id) ?? null);
      setPending(null);
    } catch (failure) {
      setDeleteError(failure instanceof Error ? failure.message : 'Не удалось удалить. Повторите попытку.');
    } finally {
      setDeleting(false);
      setRefreshKey((value) => value + 1);
      window.dispatchEvent(new Event('renflix:catalog-changed'));
    }
  }

  return (
    <section className="profile-library" aria-labelledby="profile-library-heading">
      <div className="profile-library-heading">
        <div>
          <h2 id="profile-library-heading">{admin ? 'Вся библиотека' : 'Ваши фильмы и сериалы'}</h2>
          <p>{admin ? 'Вы можете редактировать и удалять загрузки всех пользователей.' : 'Удалять можно только свои загрузки.'}</p>
        </div>
        <button className="storage-refresh" type="button" onClick={() => setRefreshKey((value) => value + 1)} aria-label="Обновить список загрузок">↻</button>
      </div>
      {error && <p className="profile-library-error" role="status">{error}</p>}
      {!titles && !error && <p className="profile-library-empty" role="status">Загружаем список…</p>}
      {titles?.length === 0 && <p className="profile-library-empty">{admin ? 'Библиотека пока пуста.' : 'Вы ещё ничего не загрузили. Добавьте первый фильм в студии.'}</p>}
      {titles && titles.length > 0 && <ul className="profile-library-list">
        {titles.map((title) => <li className="profile-library-item" key={title.id}>
          <div className="profile-library-poster" aria-hidden="true"><span>R</span><PosterImage src={title.posterUrl} /></div>
          <div className="profile-library-info">
            <h3>{title.deleting ? title.name : <Link href={`/title/${title.id}`}>{title.name}</Link>}</h3>
            <p>{title.kind === 'series' ? `Сериал · Серий: ${title.mediaCount}` : 'Фильм'}</p>
            <p title={`${title.videoBytes.toLocaleString('ru-RU')} байт`}>Видео: {formatStorageBytes(title.videoBytes)}</p>
            {admin && <p className="profile-library-owner">Загрузил: {title.ownerEmail || title.ownerName || 'Неизвестный автор'}</p>}
            {admin && !title.deleting && <Link className="admin-inline-link" href={`/studio/${title.id}`}>Редактировать ↗</Link>}
            {title.deleting && <p className="profile-library-warning">Удаление не завершено — повторите.</p>}
            {title.processing && !title.deleting && <Link className="profile-library-warning" href={admin ? '/admin#admin-processing' : '/uploads'}>Сначала отмените обработку {admin ? 'в админке' : 'в «Загрузках»'}</Link>}
          </div>
          <button className="profile-delete-button" type="button" disabled={title.processing && !title.deleting}
            aria-label={`${title.deleting ? 'Продолжить удаление' : 'Удалить'} «${title.name}»`}
            onClick={() => { setDeleteError(''); setPending(title); }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7M14 10v7" /></svg>
            {title.deleting ? 'Повторить' : 'Удалить'}
          </button>
        </li>)}
      </ul>}
      <dialog ref={dialog} className="profile-delete-dialog" aria-labelledby="delete-title-heading" aria-describedby="delete-title-description"
        onCancel={(event) => { if (deleting) event.preventDefault(); else setPending(null); }}
        onClose={() => { if (!deleting) setPending(null); }}>
        <p className="section-kicker">Освободить место</p>
        <h2 id="delete-title-heading">Удалить «{pending?.name}»?</h2>
        <p id="delete-title-description">
          {pending?.kind === 'series' ? 'Все сезоны и серии, ' : 'Видео, '}
          версии качества, обложки и субтитры будут удалены из сервиса для всех зрителей. Прогресс просмотра тоже удалится. Отменить это действие нельзя.
        </p>
        {deleteError && <p className="profile-library-error" role="alert">{deleteError}</p>}
        <div className="profile-delete-actions">
          <button ref={cancelButton} className="secondary-button" type="button" disabled={deleting} onClick={() => setPending(null)}>Отмена</button>
          <button className="primary-button" type="button" disabled={deleting} onClick={() => void remove()}>{deleting ? 'Удаляем файлы…' : 'Удалить навсегда'}</button>
        </div>
        {deleting && <p className="profile-library-empty" role="status">Дождитесь завершения удаления.</p>}
      </dialog>
    </section>
  );
}
