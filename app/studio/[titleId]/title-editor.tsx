'use client';

import NativeSelect from '@/app/components/native-select';
import Link from 'next/link';

import { type FormEvent, useEffect, useState } from 'react';
import type { CatalogTitle } from '@/lib/catalog-types';
import { lookupEpisodeNames, lookupMetadata } from '@/lib/metadata-client';
import { fillMissingEpisodeNames } from '@/lib/episode-metadata';
import PosterInput from '@/app/components/poster-input';
import QualityUpload from './quality-upload';
import EpisodeUpload from './episode-upload';
import BackgroundQualityUpload from './background-quality-upload';

export default function TitleEditor({ initialTitle }: { initialTitle: CatalogTitle }) {
  const [title, setTitle] = useState(initialTitle);
  const [name, setName] = useState(title.name);
  const [kind, setKind] = useState(title.kind);
  const [description, setDescription] = useState(title.description ?? '');
  const [year, setYear] = useState(title.year?.toString() ?? '');
  const [genre, setGenre] = useState(title.genre ?? '');
  const [rating, setRating] = useState(title.rating?.toString() ?? '');
  const [sourceUrl, setSourceUrl] = useState(title.sourceUrl ?? '');
  const [episodes, setEpisodes] = useState(title.media.map((media, index) => ({ id: media.id, seasonNumber: media.seasonNumber ?? 1, episodeNumber: media.episodeNumber ?? index + 1, episodeTitle: media.episodeTitle ?? '' })));
  const [poster, setPoster] = useState<File | null>(null);
  const [removePoster, setRemovePoster] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [qualityBusy, setQualityBusy] = useState(false);
  const [episodeBusy, setEpisodeBusy] = useState(false);
  const [metadataDirty, setMetadataDirty] = useState(false);
  const [status, setStatus] = useState('');
  const [conflict, setConflict] = useState(false);
  const disabled = busy || lookupBusy || qualityBusy || episodeBusy;

  useEffect(() => {
    if (!disabled && !metadataDirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [disabled, metadataDirty]);

  function applyTitle(updated: CatalogTitle) {
    setTitle(updated); setName(updated.name); setKind(updated.kind);
    setDescription(updated.description ?? ''); setYear(updated.year?.toString() ?? '');
    setGenre(updated.genre ?? ''); setRating(updated.rating?.toString() ?? ''); setSourceUrl(updated.sourceUrl ?? '');
    setEpisodes(updated.media.map((media, index) => ({ id: media.id, seasonNumber: media.seasonNumber ?? 1, episodeNumber: media.episodeNumber ?? index + 1, episodeTitle: media.episodeTitle ?? '' })));
    setPoster(null); setRemovePoster(false); setMetadataDirty(false); setConflict(false); setStatus('');
  }

  async function fillMetadata() {
    if (!sourceUrl.trim()) { setStatus('Вставьте ссылку на MyShows или Кинопоиск.'); return; }
    setLookupBusy(true); setStatus('Получаю метаданные и обложку…');
    try {
      const result = await lookupMetadata(sourceUrl);
      const value = result.metadata;
      if (value.title) setName(value.title);
      if (value.description) setDescription(value.description);
      if (value.year) setYear(String(value.year));
      if (value.genre) setGenre(value.genre);
      if (value.rating != null) setRating(String(value.rating));
      setKind(value.kind); setSourceUrl(value.sourceUrl);
      if (result.poster) { setPoster(result.poster); setRemovePoster(false); }
      setMetadataDirty(true);
      let notice = result.notice;
      if (value.kind === 'series') {
        try {
          const names = result.episodes ?? await lookupEpisodeNames(value.sourceUrl);
          if (!names.length) throw new Error('В источнике пока нет названий серий.');
          const filled = fillMissingEpisodeNames(episodes, names);
          setEpisodes(filled.episodes);
          notice += ` Названия серий: заполнено ${filled.count}. Свои названия сохранены.`;
        } catch (error) { notice += ` ${error instanceof Error ? error.message : 'Названия серий не загрузились.'}`; }
      }
      setStatus(notice);
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Не удалось получить метаданные.'); }
    finally { setLookupBusy(false); }
  }

  async function fillEpisodeNames() {
    if (disabled) return;
    if (!sourceUrl.trim()) { setStatus('Вставьте ссылку на сериал в MyShows или Кинопоиске в поле выше.'); return; }
    setLookupBusy(true); setStatus('Получаю названия серий…');
    try {
      const filled = fillMissingEpisodeNames(episodes, await lookupEpisodeNames(sourceUrl));
      setEpisodes(filled.episodes);
      if (filled.count) setMetadataDirty(true);
      setStatus(filled.count ? `Заполнено названий: ${filled.count}. Проверьте и сохраните изменения. Свои названия сохранены.` : 'Новых совпадений нет. Заполняются пустые названия и «Серия N»; ваши названия не заменяются.');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Не удалось получить названия.'); }
    finally { setLookupBusy(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const form = new FormData(event.currentTarget);
    form.set('updatedAt', String(title.updatedAt));
    form.set('episodes', JSON.stringify(episodes));
    form.set('removePoster', String(removePoster));
    if (poster) form.set('poster', poster);
    setBusy(true); setStatus('Сохраняю изменения…'); setConflict(false);
    try {
      const response = await fetch(`/api/library/${title.id}`, { method: 'PATCH', body: form });
      const data = await response.json() as { updatedAt: number; posterUrl: string | null; error?: string };
      if (!response.ok) { setConflict(response.status === 409); throw new Error(data.error ?? 'Не удалось сохранить изменения.'); }
      setTitle((value) => ({ ...value, name, kind, description: description || null, year: year ? Number(year) : null, genre: genre || null, rating: rating ? Number(rating) : null, sourceUrl: sourceUrl || null, updatedAt: data.updatedAt, posterUrl: data.posterUrl, media: value.media.map((item) => ({ ...item, ...episodes.find((episode) => episode.id === item.id) })) }));
      setPoster(null); setRemovePoster(false); setStatus('Изменения сохранены.');
      setMetadataDirty(false);
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Не удалось сохранить изменения.'); }
    finally { setBusy(false); }
  }

  return <main className="studio-shell">
    <header className="studio-topbar"><Link className="brand" href="/"><span className="brand-wordmark">RenFlix</span></Link><Link className="back-link" href="/">← Каталог</Link></header>
    <div className="studio-layout editor-layout"><section className="upload-panel">
      <div className="panel-header"><div><p className="section-kicker">Редактирование</p><h1>{title.name}</h1></div><Link className="back-link" href={`/title/${title.id}`}>Смотреть ↗</Link></div>
      <div className="metadata-lookup"><label className="field"><span>Ссылка на MyShows или Кинопоиск</span><input type="url" disabled={disabled} value={sourceUrl} onChange={(event) => { setSourceUrl(event.target.value); setMetadataDirty(true); }} placeholder={kind === 'series' ? 'https://myshows.me/view/83880/' : 'https://www.kinopoisk.ru/film/…/'} /></label><button type="button" className="secondary-button lookup-button" disabled={disabled} onClick={() => void fillMetadata()}>{lookupBusy ? 'Загружаю…' : 'Заполнить по ссылке'}</button><small>Для сериалов — <a href="https://myshows.me/" target="_blank" rel="noopener noreferrer">MyShows</a>: описание на русском, обложка и названия серий как в источнике. Для фильмов — Кинопоиск.</small></div>
      <form onSubmit={save} onChange={() => setMetadataDirty(true)} aria-busy={busy}>
        <fieldset className="upload-fields" disabled={disabled}>
          <div className="editor-main-grid"><PosterInput file={poster} currentUrl={title.posterUrl} removed={removePoster} disabled={disabled} onChange={(file) => { setPoster(file); setRemovePoster(false); setMetadataDirty(true); }} onRemove={() => { setPoster(null); setRemovePoster(true); setMetadataDirty(true); }} /><div className="form-grid">
            <label className="field field-wide"><span>Название</span><input name="name" required maxLength={300} value={name} onChange={(event) => setName(event.target.value)} /></label>
            <label className="field"><span>Тип</span><NativeSelect name="kind" value={kind} onChange={(event) => setKind(event.target.value as 'film' | 'series')}><option value="film">Фильм</option><option value="series">Сериал</option></NativeSelect></label>
            <label className="field"><span>Год</span><input name="year" type="number" min={1800} max={2200} value={year} onChange={(event) => setYear(event.target.value)} /></label>
            <label className="field"><span>Жанр</span><input name="genre" maxLength={300} value={genre} onChange={(event) => setGenre(event.target.value)} /></label>
            <label className="field"><span>Рейтинг</span><input name="rating" type="number" min={0} max={10} step="0.1" value={rating} onChange={(event) => setRating(event.target.value)} /></label>
          </div></div>
          <label className="field editor-description"><span>Описание</span><textarea name="description" rows={5} maxLength={10000} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
          <input type="hidden" name="sourceUrl" value={sourceUrl} />
          {kind === 'series' && <section className="episode-editor"><div className="episode-heading"><h2>Сезоны и серии</h2><button type="button" className="secondary-button" onClick={() => void fillEpisodeNames()}>Названия по ссылке</button></div>{episodes.map((episode, index) => <div className="episode-edit-row" key={episode.id}>
            <label className="field"><span>Сезон</span><input type="number" min={1} max={10000} required value={episode.seasonNumber || ''} onChange={(event) => setEpisodes((items) => items.map((item, i) => i === index ? { ...item, seasonNumber: Number(event.target.value) } : item))} /></label>
            <label className="field"><span>Серия</span><input type="number" min={1} max={10000} required value={episode.episodeNumber || ''} onChange={(event) => setEpisodes((items) => items.map((item, i) => i === index ? { ...item, episodeNumber: Number(event.target.value) } : item))} /></label>
            <label className="field"><span>Название серии</span><input maxLength={300} value={episode.episodeTitle} onChange={(event) => setEpisodes((items) => items.map((item, i) => i === index ? { ...item, episodeTitle: event.target.value } : item))} /></label>
          </div>)}</section>}
        </fieldset>
        <div className="submit-row"><div className="form-status" role="status">{status}{conflict && <Link className="conflict-link" href={`/studio/${title.id}`}>Открыть свежую версию редактора</Link>}</div><button className="primary-button" type="submit" disabled={disabled}>{busy ? 'Сохраняю…' : 'Сохранить изменения'}</button></div>
      </form>
    </section>{title.kind === 'series' && <EpisodeUpload title={title} disabled={busy || lookupBusy || qualityBusy} unsavedChanges={metadataDirty} onBusy={setEpisodeBusy} onSaved={applyTitle} />}<BackgroundQualityUpload kind={title.kind} media={title.media} disabled={busy || lookupBusy || episodeBusy || qualityBusy} /><QualityUpload media={title.media} disabled={busy || lookupBusy || episodeBusy} onBusy={setQualityBusy} /></div>
  </main>;
}
