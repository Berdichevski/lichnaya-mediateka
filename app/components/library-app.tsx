'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import type { CatalogTitle } from '@/lib/catalog-types';
import { episodeCount, watchPercent, watchTarget, type ProgressMap } from '@/lib/title-navigation';
import { profileInitial } from '@/lib/profile-initial';
import PlaybackIcon from './playback-icon';
import PosterImage from './poster-image';
import TitleCard from './title-card';

export default function LibraryApp({ initialTitles, initialProgress, user }: {
  initialTitles: CatalogTitle[];
  initialProgress: ProgressMap;
  user: { displayName: string; email: string };
}) {
  const [titles, setTitles] = useState(initialTitles);
  const [progress, setProgress] = useState(initialProgress);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [catalogFilter, setCatalogFilter] = useState<'all' | 'series' | 'film'>('all');

  useEffect(() => {
    const readJson = async <T,>(path: string): Promise<T | null> => {
      const response = await fetch(path);
      if (response.status === 401) { window.location.assign('/auth?return_to=%2F'); return null; }
      return response.ok ? response.json() as Promise<T> : null;
    };
    const refresh = () => {
      readJson<{ titles: CatalogTitle[] }>('/api/catalog').then((data) => { if (data?.titles) setTitles(data.titles); }).catch(() => undefined);
      readJson<{ progress: ProgressMap }>('/api/progress').then((data) => { if (data?.progress) setProgress(data.progress); }).catch(() => undefined);
    };
    refresh();
    const interval = window.setInterval(refresh, 5000);
    window.addEventListener('renflix:catalog-changed', refresh);
    return () => { window.clearInterval(interval); window.removeEventListener('renflix:catalog-changed', refresh); };
  }, []);

  useEffect(() => {
    if (!searchOpen || !query.trim()) return;
    const timeout = window.setTimeout(() => document.getElementById('catalog')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 180);
    return () => window.clearTimeout(timeout);
  }, [query, searchOpen]);

  const visibleTitles = useMemo(() => titles.filter((title) => {
    const matchesFilter = catalogFilter === 'all' || title.kind === catalogFilter;
    const haystack = `${title.name} ${title.genre ?? ''} ${title.description ?? ''}`.toLowerCase();
    return matchesFilter && (!query.trim() || haystack.includes(query.toLowerCase().trim()));
  }), [titles, catalogFilter, query]);
  const firstTitle = visibleTitles[0] ?? titles[0];
  // Flatten episodes only to find the user's continuation, never for catalog cards.
  const latest = titles.flatMap((title) => title.media.map((media) => ({ title, media })))
    .filter(({ media }) => (progress[media.id]?.positionSeconds ?? 0) > 0)
    .sort((a, b) => (progress[b.media.id]?.updatedAt ?? 0) - (progress[a.media.id]?.updatedAt ?? 0))[0];
  const resumeMedia = latest ? watchTarget(latest.title.media, progress) : null;
  const resumeProgress = resumeMedia ? progress[resumeMedia.id] : undefined;
  const scrollCatalog = () => document.getElementById('catalog')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const chooseFilter = (filter: 'all' | 'series' | 'film') => { setCatalogFilter(filter); window.setTimeout(scrollCatalog, 0); };

  return <main className="site-shell">
    <header className="topbar">
      <Link className="brand" href="#top" aria-label="RenFlix — главная"><span className="brand-wordmark">RenFlix</span></Link>
      <nav className="main-nav" aria-label="Основная навигация">
        <Link className={catalogFilter === 'all' ? 'active' : ''} href="#catalog" onClick={(event) => { event.preventDefault(); chooseFilter('all'); }}>Главная</Link>
        <Link className={catalogFilter === 'series' ? 'active' : ''} href="#catalog" onClick={(event) => { event.preventDefault(); chooseFilter('series'); }}>Сериалы</Link>
        <Link className={catalogFilter === 'film' ? 'active' : ''} href="#catalog" onClick={(event) => { event.preventDefault(); chooseFilter('film'); }}>Фильмы</Link>
        <Link href="/uploads">Загрузки</Link>
        <Link href={resumeMedia ? '#continue-title' : '#catalog'}>Мой список</Link>
      </nav>
      <div className="top-actions">
        {searchOpen && <input className="top-search" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); scrollCatalog(); } }} autoFocus placeholder="Поиск" aria-label="Поиск по библиотеке" />}
        <button className="icon-button" type="button" aria-label="Поиск" aria-expanded={searchOpen} onClick={() => setSearchOpen((value) => !value)}><span className="search-glyph" aria-hidden="true" /></button>
        <Link className="studio-button" href="/studio"><span>＋</span> Добавить</Link>
        <Link className="avatar" href="/profile" aria-label={`Профиль: ${user.displayName || user.email}`} title={user.displayName || user.email}>{profileInitial(user.displayName, user.email)}</Link>
      </div>
    </header>
    {firstTitle ? <section className="hero" id="top">
      <div className={`hero-art ${firstTitle.posterUrl ? 'hero-has-poster' : ''}`} aria-hidden="true"><PosterImage src={firstTitle.posterUrl} eager /><span className="orb orb-one" /><span className="orb orb-two" /><span className="film-frame frame-one" /><span className="film-frame frame-two" /></div>
      <div className="hero-copy"><span className="eyebrow">{firstTitle.kind === 'series' ? 'Сериал' : 'Фильм'}{firstTitle.year ? ` · ${firstTitle.year}` : ''}</span><h1>{firstTitle.name}</h1>{firstTitle.description && <p>{firstTitle.description}</p>}<div className="hero-actions"><Link className="primary-button" href={`/title/${firstTitle.id}`}><PlaybackIcon />{firstTitle.kind === 'series' ? 'Открыть сериал' : 'Открыть фильм'}</Link><Link className="secondary-button" href="#catalog">К каталогу</Link></div></div>
      <div className="hero-meta">{firstTitle.rating != null && <span className="rating">{firstTitle.rating}</span>}{firstTitle.genre && <span>{firstTitle.genre}</span>}<span>{firstTitle.kind === 'series' ? episodeCount(firstTitle.media.length) : 'Фильм'}</span></div>
    </section> : <section className="hero library-empty-hero" id="top"><div className="hero-copy"><p className="eyebrow">Ваша коллекция</p><h1>В библиотеке пока пусто</h1><div className="hero-actions"><Link className="primary-button" href="/studio">Добавить фильм или сериал</Link></div></div></section>}
    {latest && resumeMedia && <section className="content-section continue-section" aria-labelledby="continue-title">
      <div className="section-heading"><div><p className="section-kicker">Для вас</p><h2 id="continue-title">Продолжить просмотр</h2></div><Link href={`/title/${latest.title.id}`}>{latest.title.kind === 'series' ? 'Все серии →' : 'О фильме →'}</Link></div>
      <Link className="continue-card" href={`/watch/${resumeMedia.id}`}><div className="continue-poster poster-violet"><PosterImage src={latest.title.posterUrl} /><span className="play-badge"><PlaybackIcon /></span></div>
        <div className="continue-copy"><span className="episode-label">{latest.title.name}{latest.title.kind === 'series' ? ` · ${resumeMedia.seasonNumber ?? 1} сезон, ${resumeMedia.episodeNumber ?? 1} серия` : ''}</span><h3>{resumeMedia.episodeTitle ?? latest.title.name}</h3><p>{resumeProgress?.durationSeconds && resumeProgress.positionSeconds ? `${Math.max(1, Math.ceil((resumeProgress.durationSeconds - resumeProgress.positionSeconds) / 60))} мин осталось` : 'Начать просмотр'}</p><div className="progress-track" aria-label="Прогресс просмотра"><span style={{ width: `${watchPercent(resumeProgress)}%` }} /></div></div>
      </Link>
    </section>}
    <section className="content-section" id="catalog" aria-labelledby="catalog-title">
      <div className="section-heading"><div><p className="section-kicker">Ваша коллекция</p><h2 id="catalog-title">Смотреть сейчас</h2></div><div className="filter-pills" aria-label="Фильтр каталога"><button className={catalogFilter === 'all' ? 'selected' : ''} type="button" onClick={() => chooseFilter('all')}>Все</button><button className={catalogFilter === 'series' ? 'selected' : ''} type="button" onClick={() => chooseFilter('series')}>Сериалы</button><button className={catalogFilter === 'film' ? 'selected' : ''} type="button" onClick={() => chooseFilter('film')}>Фильмы</button></div></div>
      {visibleTitles.length === 0 ? <div className="empty-state">{titles.length ? 'Ничего не найдено. Попробуйте другой запрос.' : 'Загруженные фильмы и сериалы появятся здесь.'}</div> : <div className="episode-grid title-grid">{visibleTitles.map((title, index) => <TitleCard title={title} index={index} progress={progress} key={title.id} />)}</div>}
    </section>
  </main>;
}
