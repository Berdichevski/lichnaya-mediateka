'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { AdminOverview, AdminUserDetail } from '@/lib/admin-types';
import StorageCard from '@/app/profile/storage-card';
import ProfileLibrary from '@/app/profile/profile-library';
import DeeplexImport from './deeplex-import';

const surfaceNames: Record<string, string> = { catalog: 'Каталог', title: 'Страница фильма', watch: 'Плеер', studio: 'Студия', profile: 'Профиль', uploads: 'Загрузки', admin: 'Админка', auth: 'Вход' };
const eventNames: Record<string, string> = { visit: 'Посещение сайта', play: 'Запуск просмотра', login: 'Вход в аккаунт', register: 'Регистрация', upload: 'Добавлена загрузка', ready: 'Видео готовы', edit: 'Редактирование', delete: 'Удаление релиза', cancel: 'Обработка остановлена' };
const jobNames: Record<string, string> = { queued: 'В очереди', preparing: 'Подготовка', converting: 'Преобразование', uploading: 'Загрузка', saving: 'Сохранение', error: 'Ошибка' };
const date = (value: number | null) => value == null ? 'Нет данных' : new Date(value).toLocaleString('ru-RU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const minutes = (value: number) => `${Math.floor(value / 60)} мин`;

function Pager({ page, more, busy, change, label }: { page: number; more: boolean; busy: boolean; change: (page: number) => void; label: string }) {
  if (!page && !more) return null;
  return <nav className="admin-pagination" aria-label={label}><button className="secondary-button" disabled={busy || page === 0} onClick={() => change(page - 1)}>← Назад</button><span>Страница {page + 1}</span><button className="secondary-button" disabled={busy || !more} onClick={() => change(page + 1)}>Далее →</button></nav>;
}

export default function AdminClient({ initial }: { initial: AdminOverview }) {
  const [overview, setOverview] = useState(initial);
  const [userPage, setUserPage] = useState(0);
  const [eventPage, setEventPage] = useState(0);
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [mergeSource, setMergeSource] = useState('');
  const [mergeTarget, setMergeTarget] = useState('');
  const [merging, setMerging] = useState(false);
  const [mergeStatus, setMergeStatus] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const [detailPage, setDetailPage] = useState(0);
  const [detailError, setDetailError] = useState('');
  const detailPanel = useRef<HTMLElement>(null);

  useEffect(() => {
    let disposed = false;
    let controller: AbortController | null = null;
    async function load() {
      if (document.visibilityState === 'hidden' || controller) return;
      controller = new AbortController(); setBusy(true);
      try {
        const params = new URLSearchParams({ userPage: String(userPage), eventPage: String(eventPage), query });
        const response = await fetch(`/api/admin/overview?${params}`, { cache: 'no-store', signal: controller.signal });
        const body = await response.json() as { overview?: AdminOverview; error?: string };
        if (!response.ok || !body.overview) throw new Error(body.error || 'Не удалось обновить данные.');
        if (!disposed) { setOverview(body.overview); setError(''); }
      } catch (failure) { if (!disposed) setError(failure instanceof Error ? failure.message : 'Не удалось обновить данные.'); }
      finally { controller = null; if (!disposed) setBusy(false); }
    }
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    const update = () => void load();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('renflix:catalog-changed', update);
    return () => { disposed = true; controller?.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', update); window.removeEventListener('renflix:catalog-changed', update); };
  }, [userPage, eventPage, query, refresh]);

  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    detailPanel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    void fetch(`/api/admin/users/${selectedId}?page=${detailPage}`, { cache: 'no-store', signal: controller.signal }).then(async (response) => {
      const body = await response.json() as { detail?: AdminUserDetail; error?: string };
      if (!response.ok || !body.detail) throw new Error(body.error || 'Не удалось получить историю.');
      if (!controller.signal.aborted) setDetail(body.detail);
    }).catch((failure) => { if (!controller.signal.aborted) setDetailError(failure instanceof Error ? failure.message : 'Не удалось получить историю.'); });
    return () => controller.abort();
  }, [selectedId, detailPage]);

  function selectUser(id: string) {
    if (id === selectedId && detailPage === 0) { detailPanel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    setDetail(null); setDetailError(''); setDetailPage(0); setSelectedId(id);
  }

  function changeDetailPage(page: number) { setDetail(null); setDetailError(''); setDetailPage(page); }

  async function cancelJob(job: AdminOverview['jobs'][number]) {
    if (cancelling || !window.confirm(`Остановить обработку «${job.titleName}» пользователя ${job.email}? Уже опубликованные серии останутся доступны.`)) return;
    setCancelling(job.id);
    try {
      const response = await fetch(`/api/admin/processing/${job.id}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) });
      const body = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !body.ok) throw new Error(body.error || 'Не удалось остановить обработку.');
      setRefresh((value) => value + 1);
      window.dispatchEvent(new Event('renflix:catalog-changed'));
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Не удалось остановить обработку.'); }
    finally { setCancelling(null); }
  }

  async function mergeTitles(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (merging || !window.confirm('Перенести все серии в основную карточку? Вторая карточка исчезнет из каталога, видео и прогресс сохранятся.')) return;
    setMerging(true); setMergeStatus('');
    try {
      const response = await fetch('/api/admin/titles/merge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceId: mergeSource.trim(), targetId: mergeTarget.trim(), confirm: true }) });
      const body = await response.json() as { ok?: boolean; targetId?: string; moved?: number; total?: number; error?: string };
      if (!response.ok || !body.ok) throw new Error(body.error || 'Не удалось объединить сериалы.');
      setMergeSource(''); setMergeTarget(''); setMergeStatus(`Готово: перенесено ${body.moved} серий, всего ${body.total}.`);
      setRefresh((value) => value + 1); window.dispatchEvent(new Event('renflix:catalog-changed'));
    } catch (failure) { setMergeStatus(failure instanceof Error ? failure.message : 'Не удалось объединить сериалы.'); }
    finally { setMerging(false); }
  }

  const summary = overview.summary;
  const maximum = Math.max(1, ...overview.daily.map((day) => day.users));
  return <main className="admin-shell">
    <header className="studio-topbar"><Link className="brand" href="/"><span className="brand-wordmark">RenFlix</span></Link><Link className="back-link" href="/profile">← Профиль</Link></header>
    <div className="admin-content">
      <div className="admin-heading"><div><p className="section-kicker">Только для администратора</p><h1>RenFlix под контролем.</h1><p>Активность зрителей и управление всей библиотекой.</p></div><button className="secondary-button" disabled={busy} onClick={() => setRefresh((value) => value + 1)}>{busy ? 'Обновляем…' : 'Обновить данные'}</button></div>
      <nav className="admin-nav" aria-label="Разделы админки"><a href="#admin-overview">Обзор</a><a href="#admin-users">Пользователи</a><a href="#admin-events">События</a><a href="#admin-processing">Обработка</a><a href="#admin-import">Импорт</a><a href="#admin-library">Библиотека</a></nav>
      {error && <p className="admin-error" role="alert">{error}</p>}
      <section id="admin-overview" className="admin-stats" aria-label="Статистика RenFlix">
        <article><p>Пользователей</p><strong>{summary.users}</strong><span>{summary.online} на сайте за последние 2 минуты</span></article>
        <article><p>Активны за 24 часа</p><strong>{summary.active24h}</strong><span>По посещениям после обновления</span></article>
        <article><p>В библиотеке</p><strong>{summary.films + summary.series}</strong><span>{summary.films} фильмов · {summary.series} сериалов · {summary.videos} видео</span></article>
        <article><p>Начатые видео</p><strong>{summary.startedVideos}</strong><span>Пары «зритель — видео» с сохранённым прогрессом</span></article>
      </section>
      <div className="admin-overview-grid">
        <section className="admin-panel"><div className="admin-panel-heading"><h2>Активность за 14 дней</h2><span>По дням UTC</span></div><p className="admin-muted">Уникальные пользователи с открытой вкладкой сайта.</p>
          <ol className="admin-chart" aria-label="Активные пользователи по дням">{overview.daily.map((day) => <li key={day.day} aria-label={`${day.day}: ${day.users} пользователей`}><strong aria-hidden="true">{day.users}</strong><div className="admin-chart-track" aria-hidden="true"><span style={{ height: `${day.users / maximum * 100}%` }} /></div><small aria-hidden="true">{day.day.slice(8)}.{day.day.slice(5, 7)}</small></li>)}</ol>
          <p className="admin-footnote">Посещения и события собираются с этого обновления. Нули за предыдущие дни означают отсутствие данных, а не отсутствие зрителей.</p>
        </section>
        <section className="admin-panel"><h2>Популярное</h2><p className="admin-muted">По сохранённому прогрессу за всё время.</p><ol className="admin-popular">{overview.popular.map((title) => <li key={title.id}><Link href={`/title/${title.id}`}>{title.name}</Link><span>{title.viewers} зрителей</span></li>)}</ol>{!overview.popular.length && <p className="admin-empty">Просмотров пока нет.</p>}</section>
      </div>
      <section id="admin-users" className="admin-panel">
        <div className="admin-panel-heading"><h2>Все пользователи</h2><form className="admin-search" onSubmit={(event) => { event.preventDefault(); setUserPage(0); setQuery(draft.trim()); }}><input aria-label="Поиск пользователя по имени или email" maxLength={100} placeholder="Имя или email" value={draft} onChange={(event) => setDraft(event.target.value)} /><button className="secondary-button" type="submit">Найти</button></form></div>
        <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>Пользователь</th><th>Последнее посещение</th><th>Последний вход</th><th>Просмотры / загрузки</th><th>Регистрация</th></tr></thead><tbody>{overview.users.map((user) => <tr key={user.id}><td><button className="admin-user-button" onClick={() => selectUser(user.id)}><strong>{user.displayName}</strong><span>{user.email}</span></button></td><td><span className={user.lastSeenAt && overview.checkedAt - user.lastSeenAt < 120_000 ? 'admin-online' : ''}>{date(user.lastSeenAt)}</span><small>{user.surface ? surfaceNames[user.surface] || 'Сайт' : 'Ещё не заходил после обновления'}</small></td><td>{date(user.lastLoginAt)}</td><td>{user.startedVideos} видео / {user.titleCount} релизов</td><td>{date(user.createdAt)}</td></tr>)}</tbody></table></div>
        {!overview.users.length && <p className="admin-empty">Пользователи не найдены.</p>}
        <Pager label="Страницы пользователей" page={userPage} more={overview.usersHasMore} busy={busy} change={setUserPage} />
        <p className="admin-footnote">Нажмите на пользователя, чтобы посмотреть его прогресс. Последний вход определяется по сохранившимся сессиям; выход из аккаунта может убрать эту дату.</p>
      </section>
      {selectedId && <section ref={detailPanel} className="admin-panel admin-user-detail" aria-live="polite"><div className="admin-panel-heading"><h2>{detail ? `Просмотры: ${detail.user.displayName}` : 'История просмотров'}</h2><button className="secondary-button" onClick={() => setSelectedId(null)}>Закрыть</button></div>
        {detailError ? <p className="admin-error">{detailError}</p> : !detail ? <p className="admin-muted">Загружаем историю…</p> : <><p className="admin-muted">{detail.user.email}</p><ul className="admin-progress-list">{detail.progress.map((item) => <li key={item.mediaId}><div><Link href={`/title/${item.titleId}`}>{item.titleName}</Link>{item.seasonNumber != null && <small>Сезон {item.seasonNumber} · Серия {item.episodeNumber} · {item.episodeTitle}</small>}<small>{date(item.updatedAt)} · {minutes(item.positionSeconds)}{item.durationSeconds > 0 ? ` из ${minutes(item.durationSeconds)}` : ''}</small></div><progress aria-label={`Прогресс: ${item.titleName}`} max={100} value={item.durationSeconds > 0 ? Math.min(100, Math.round(item.positionSeconds / item.durationSeconds * 100)) : 0} /></li>)}</ul>{!detail.progress.length && <p className="admin-empty">Сохранённых просмотров нет.</p>}<Pager label="Страницы просмотров" page={detailPage} more={detail.hasMore} busy={false} change={changeDetailPage} /></>}
      </section>}
      <section id="admin-events" className="admin-panel"><div className="admin-panel-heading"><h2>Журнал активности</h2><span>Последние 90 дней</span></div><div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>Время</th><th>Пользователь</th><th>Действие</th><th>Фильм или сериал</th></tr></thead><tbody>{overview.events.map((event) => <tr key={event.id}><td>{date(event.createdAt)}</td><td>{event.email}</td><td>{eventNames[event.kind] || 'Действие'}</td><td>{event.titleName || '—'}</td></tr>)}</tbody></table></div>{!overview.events.length && <p className="admin-empty">Новые действия появятся здесь после посещений и просмотров.</p>}<Pager label="Страницы событий" page={eventPage} more={overview.eventsHasMore} busy={busy} change={setEventPage} /></section>
      <section id="admin-processing" className="admin-panel"><h2>Незавершённые загрузки</h2><p className="admin-muted">Чтобы удалить обрабатываемый релиз, сначала остановите его загрузку. Показаны последние 50 задач.</p><ul className="admin-jobs">{overview.jobs.map((job) => <li key={job.id}><div><strong>{job.titleName}</strong><small>{job.email} · {jobNames[job.state] || job.state}{job.percent != null ? ` · ${job.percent}%` : ''}</small><small>Обновлено {date(job.updatedAt)}</small></div><button className="profile-delete-button" disabled={cancelling != null || job.state === 'saving'} onClick={() => void cancelJob(job)}>{cancelling === job.id ? 'Останавливаем…' : 'Остановить'}</button></li>)}</ul>{!overview.jobs.length && <p className="admin-empty">Все загрузки завершены.</p>}</section>
      <section className="admin-panel"><h2>Объединить сезоны</h2><p className="admin-muted">Серии из дополнительной карточки перейдут в основную. Видео, субтитры и прогресс просмотра сохранятся.</p><form className="admin-merge-form" onSubmit={(event) => void mergeTitles(event)}><label>Дополнительная карточка<input required aria-label="ID дополнительной карточки" value={mergeSource} onChange={(event) => setMergeSource(event.target.value)} /></label><label>Основная карточка<input required aria-label="ID основной карточки" value={mergeTarget} onChange={(event) => setMergeTarget(event.target.value)} /></label><button className="secondary-button" disabled={merging} type="submit">{merging ? 'Объединяем…' : 'Объединить'}</button></form>{mergeStatus && <p className={mergeStatus.startsWith('Готово') ? 'admin-muted' : 'admin-error'} role="status">{mergeStatus}</p>}</section>
      <DeeplexImport />
      <section id="admin-library" className="admin-panel admin-library"><StorageCard /><ProfileLibrary admin /></section>
      <p className="admin-footnote">Обновлено {date(overview.checkedAt)}. Пароли, токены сессий и IP-адреса здесь не отображаются.</p>
    </div>
  </main>;
}
