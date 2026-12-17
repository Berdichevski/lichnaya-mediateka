'use client';

import NativeSelect from '@/app/components/native-select';
import Link from 'next/link';

import { FormEvent, type InputHTMLAttributes, useEffect, useMemo, useRef, useState } from 'react';
import { isAvi, MAX_RELEASE_FILES, prettySize, uploadFileError, videoContentType, VIDEO_ACCEPT } from '@/lib/video-formats';
import { enqueueProcessing } from '@/lib/processing-queue';
import { lookupEpisodeNames, lookupMetadata } from '@/lib/metadata-client';
import { episodeNameAt, type EpisodeName } from '@/lib/episode-metadata';
import { planEpisodeFiles } from '@/lib/episode-file-slots';
import PosterInput from '@/app/components/poster-input';
import type { CatalogTitle } from '@/lib/catalog-types';

type User = { displayName: string; email: string } | null;
type Transfer = { phase: 'preparing' | 'uploading' | 'saving' | 'done' | 'error' | 'cancelled'; label: string; fileName?: string; percent: number | null; sent?: number; total?: number; speed?: number };
type EpisodeSlot = { seasonNumber: string; episodeNumber: string; episodeTitle: string | null };
const directoryInput = { webkitdirectory: '', directory: '' } as unknown as InputHTMLAttributes<HTMLInputElement>;

export default function StudioClient({ user }: { user: User }) {
  const [kind, setKind] = useState<'series' | 'film'>('series');
  const [videos, setVideos] = useState<File[]>([]);
  const [poster, setPoster] = useState<File | null>(null);
  const [library, setLibrary] = useState<CatalogTitle[]>([]);
  const [savedTitleId, setSavedTitleId] = useState('');
  const [subtitles, setSubtitles] = useState<File[]>([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [metadataBusy, setMetadataBusy] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [year, setYear] = useState('');
  const [genre, setGenre] = useState('');
  const [rating, setRating] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [season, setSeason] = useState('1');
  const [firstEpisode, setFirstEpisode] = useState('1');
  const [episodeSlots, setEpisodeSlots] = useState<EpisodeSlot[]>([]);
  const [importedNames, setImportedNames] = useState<{ sourceUrl: string; episodes: EpisodeName[] } | null>(null);
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const [completed, setCompleted] = useState(0);
  const [authRequired, setAuthRequired] = useState(false);
  const active = useRef<AbortController | null>(null);
  const totalSize = useMemo(() => videos.reduce((sum, file) => sum + file.size, 0), [videos]);
  const names = importedNames?.sourceUrl === sourceUrl ? importedNames.episodes : [];
  const episodeTitle = (slot: EpisodeSlot) => slot.episodeTitle ?? episodeNameAt(names, Number(slot.seasonNumber), Number(slot.episodeNumber)) ?? '';

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => { fetch('/api/catalog').then((response) => response.ok ? response.json() as Promise<{ titles: CatalogTitle[] }> : null).then((data) => { if (data) setLibrary(data.titles.filter((title) => title.canEdit)); }).catch(() => undefined); }, [savedTitleId]);
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  async function loadMetadata() {
    if (!sourceUrl.trim()) { setStatus('Вставьте ссылку на MyShows или Кинопоиск.'); return; }
    setMetadataBusy(true); setStatus('Получаю метаданные…');
    try {
      const result = await lookupMetadata(sourceUrl);
      const metadata = result.metadata;
      if (metadata.title) setName(metadata.title);
      if (metadata.description) setDescription(metadata.description);
      if (metadata.year) setYear(String(metadata.year));
      if (metadata.genre) setGenre(metadata.genre);
      if (metadata.rating != null) setRating(String(metadata.rating));
      setKind(metadata.kind);
      setSourceUrl(metadata.sourceUrl);
      if (result.poster) setPoster(result.poster);
      let notice = result.notice;
      if (metadata.kind === 'series') {
        try {
          const episodes = result.episodes ?? await lookupEpisodeNames(metadata.sourceUrl);
          if (!episodes.length) throw new Error('В источнике пока нет названий серий.');
          setImportedNames({ sourceUrl: metadata.sourceUrl, episodes });
          notice += ' Названия серий загружены — выберите сезон.';
        } catch (error) { notice += ` ${error instanceof Error ? error.message : 'Названия серий не загрузились.'}`; }
      }
      setStatus(notice);
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Не удалось получить метаданные.'); }
    finally { setMetadataBusy(false); }
  }

  async function loadEpisodeNames() {
    if (busy || metadataBusy) return;
    if (!sourceUrl.trim()) { setStatus('Вставьте ссылку на сериал в MyShows или Кинопоиске выше.'); return; }
    setMetadataBusy(true); setStatus('Получаю названия серий…');
    try {
      const episodes = await lookupEpisodeNames(sourceUrl);
      setImportedNames({ sourceUrl: sourceUrl, episodes });
      setStatus('Названия подставляются по выбранному сезону и номеру файла. Ручные правки сохранены.');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Не удалось получить названия.'); }
    finally { setMetadataBusy(false); }
  }

  function selectVideos(files: File[]) {
    if (files.length > MAX_RELEASE_FILES) { setStatus(`Не более ${MAX_RELEASE_FILES} видео за раз.`); return; }
    const invalid = files.map(uploadFileError).find(Boolean);
    if (invalid) { setStatus(invalid); return; }
    const planned = planEpisodeFiles(files, Number(season), Number(firstEpisode));
    setVideos(planned.map((item) => item.file));
    setEpisodeSlots(planned.map((item) => ({ seasonNumber: String(item.seasonNumber), episodeNumber: String(item.episodeNumber), episodeTitle: null })));
    const detectedSeasons = [...new Set(planned.map((item) => item.seasonNumber))].sort((a, b) => a - b);
    setCompleted(0); setTransfer(null);
    setStatus(kind === 'series' && detectedSeasons.length > 1 ? `Распознаны сезоны: ${detectedSeasons.join(', ')}. Проверьте номера перед сохранением.` : '');
  }

  function selectFolder(files: File[]) {
    const videos = files.filter((file) => videoContentType(file.name) || isAvi(file));
    if (!videos.length) { setStatus('В выбранной папке нет поддерживаемых видеофайлов.'); return; }
    selectVideos(videos);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || metadataBusy) return;
    if (!videos.length || videos.length > MAX_RELEASE_FILES) { setStatus(`Выберите от 1 до ${MAX_RELEASE_FILES} видеофайлов.`); return; }
    const invalid = videos.map(uploadFileError).find(Boolean);
    if (invalid) { setStatus(invalid); return; }
    // Capture the element and fields before awaiting; React's currentTarget is
    // cleared after the event handler yields, and disabled fields are omitted.
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const files = videos.map((file, index) => {
      const slot = episodeSlots[index] ?? { seasonNumber: season, episodeNumber: String(index + 1), episodeTitle: null };
      return { name: file.name, size: file.size, seasonNumber: kind === 'series' ? Number(slot.seasonNumber) : null, episodeNumber: kind === 'series' ? Number(slot.episodeNumber) : null, episodeTitle: kind === 'series' ? episodeTitle(slot).trim() || `Серия ${slot.episodeNumber}` : null };
    });
    if (kind === 'series') {
      const slots = new Set<string>();
      for (const file of files) {
        if (![file.seasonNumber, file.episodeNumber].every((number) => Number.isInteger(number) && number! >= 1 && number! <= 10000)) { setStatus('Номера сезонов и серий должны быть от 1 до 10000.'); return; }
        const key = `${file.seasonNumber}:${file.episodeNumber}`;
        if (slots.has(key)) { setStatus('Номера серий внутри сезона не должны повторяться.'); return; }
        slots.add(key);
        if ((file.episodeTitle?.length ?? 0) > 300) { setStatus('Название серии должно быть короче 300 символов.'); return; }
      }
    }
    if (poster) form.set('poster', poster);
    if (poster instanceof File && poster.size > 8 * 1024 ** 2) { setStatus('Обложка должна быть не больше 8 МБ.'); return; }
    if (subtitles.length > MAX_RELEASE_FILES || subtitles.some((file) => file.size > 2 * 1024 ** 2) || subtitles.reduce((sum, file) => sum + file.size, 0) > 6 * 1024 ** 2) { setStatus('Субтитры: до 2 МБ на файл и до 6 МБ всего.'); return; }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setCompleted(0); setStatus(''); setAuthRequired(false);
    setTransfer({ phase: 'preparing', label: 'Создание фоновой загрузки', percent: 0 });
    try {
      controller.signal.throwIfAborted();
      form.set('files', JSON.stringify(files));
      // The server keeps the metadata and subtitles while this tab processes the
      // source bytes. The queue owns the File objects after this function returns.
      subtitles.forEach((file, index) => form.append(`subtitles:${index}`, file));
      const job = await enqueueProcessing(form, videos, controller.signal, (loaded, total) => setTransfer({ phase: 'preparing', label: 'Сохраняю карточку загрузки', percent: total ? Math.floor(loaded / total * 100) : null }));
      setSavedTitleId(job.titleId);
      setTransfer({ phase: 'preparing', label: 'Фоновая обработка запущена', percent: 0 });
      setStatus('Фильм появился в каталоге. Обработка продолжается на странице «Загрузки».');
      setVideos([]); setEpisodeSlots([]); setSubtitles([]); setPoster(null); setName(''); setDescription(''); setYear(''); setGenre(''); setRating(''); setSourceUrl(''); setImportedNames(null); setSeason('1'); setFirstEpisode('1');
      formElement.reset();
    } catch (error) {
      const cancelled = controller.signal.aborted;
      setTransfer((value) => ({ phase: cancelled ? 'cancelled' : 'error', label: cancelled ? 'Загрузка отменена' : 'Загрузка не создана', percent: value?.percent ?? null }));
      setStatus(cancelled ? 'Файлы остались в форме — можно попробовать снова.' : error instanceof Error ? error.message : 'Не удалось загрузить релиз.');
      setAuthRequired(error instanceof Error && 'status' in error && (error as { status?: number }).status === 401);
    } finally { active.current = null; setBusy(false); }
  }

  return <main className="studio-shell">
    <header className="studio-topbar"><Link className="brand" href="/"><span className="brand-wordmark">RenFlix</span></Link><div className="studio-nav-links"><Link className="back-link" href="/uploads">Загрузки</Link><Link className="back-link" href="/">← Вернуться в каталог</Link></div></header>
    <div className="studio-layout"><section className="upload-panel">
      <div className="panel-header"><div><p className="section-kicker">Новый релиз</p><h1>Добавить фильм или сериал</h1></div><span className="secure-chip">⌾ Ваша библиотека</span></div>
      {(!user || authRequired) && <div className="auth-banner"><b>Войдите в RenFlix, чтобы загружать контент.</b><Link href="/auth?return_to=%2Fstudio">Войти →</Link></div>}
      <div className="metadata-lookup">
        <label className="field"><span>Ссылка на MyShows или Кинопоиск</span><input type="url" disabled={busy || metadataBusy} value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder={kind === 'series' ? 'https://myshows.me/view/83880/' : 'https://www.kinopoisk.ru/film/…/'} /></label>
        <button className="secondary-button lookup-button" type="button" onClick={() => void loadMetadata()} disabled={metadataBusy || busy}>{metadataBusy ? 'Загружаю…' : 'Заполнить по ссылке'}</button>
        <small>Для сериалов — <a href="https://myshows.me/" target="_blank" rel="noopener noreferrer">MyShows</a>: описание на русском, обложка и названия серий как в источнике. Для фильмов — Кинопоиск.</small>
      </div>
      <form onSubmit={submit} aria-busy={busy}>
        <fieldset className="upload-fields" disabled={busy || metadataBusy}>
          <div className="form-grid">
            <label className="field field-wide"><span>Название</span><input required maxLength={300} name="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Например, Второе дыхание" /></label>
            <label className="field"><span>Тип</span><NativeSelect name="kind" value={kind} onChange={(event) => setKind(event.target.value as 'series' | 'film')}><option value="series">Сериал</option><option value="film">Фильм</option></NativeSelect></label>
            <label className="field"><span>Год</span><input name="year" type="number" min="1900" max="2100" value={year} onChange={(event) => setYear(event.target.value)} placeholder="2026" /></label>
            <label className="field"><span>Жанр</span><input name="genre" value={genre} onChange={(event) => setGenre(event.target.value)} placeholder="Драма, триллер" /></label>
            <label className="field"><span>Рейтинг</span><input name="rating" type="number" min="0" max="10" step="0.1" value={rating} onChange={(event) => setRating(event.target.value)} placeholder="8.7" /></label>
            {kind === 'series' && <label className="field"><span>Сезон по умолчанию</span><input name="season" type="number" min="1" max="10000" required value={season} onChange={(event) => setSeason(event.target.value)} /></label>}
            {kind === 'series' && <label className="field"><span>Первая серия по умолчанию</span><input type="number" min="1" max="10000" required value={firstEpisode} onChange={(event) => setFirstEpisode(event.target.value)} /></label>}
            <label className="field field-wide"><span>Описание</span><textarea name="description" rows={4} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Коротко о сюжете и настроении…" /></label>
            {kind === 'series' && <div className="field field-wide"><div className="episode-heading"><small>Имена S02E03 и папки «Season 2»/«Сезон 2» распознаются автоматически. Все номера и названия можно проверить после выбора файлов.</small><button type="button" className="secondary-button" onClick={() => void loadEpisodeNames()}>Названия по ссылке</button></div></div>}
          </div>
          <input type="hidden" name="sourceUrl" value={sourceUrl} />
          <div className={`file-drop-grid ${kind === 'series' ? 'file-drop-grid-series' : ''}`}>
            <label className="file-drop"><input aria-label="Выбрать видеофайлы" type="file" accept={VIDEO_ACCEPT} multiple required={kind !== 'series'} onChange={(event) => selectVideos(Array.from(event.target.files ?? []))} /><span className="drop-icon">↥</span><b>Видео или несколько серий</b><small>MP4, AVI, WebM, MOV, MKV<br />{videos.length ? `${videos.length} файлов · ${prettySize(totalSize)}` : `До ${MAX_RELEASE_FILES} файлов`}</small></label>
            {kind === 'series' && <label className="file-drop"><input aria-label="Выбрать папку с сезонами" type="file" accept={VIDEO_ACCEPT} multiple {...directoryInput} onChange={(event) => selectFolder(Array.from(event.target.files ?? []))} /><span className="drop-icon">▦</span><b>Папка с сезонами</b><small>До {MAX_RELEASE_FILES} файлов из вложенных папок</small></label>}
            <PosterInput file={poster} disabled={busy || metadataBusy} onChange={setPoster} onRemove={() => setPoster(null)} />
            <label className="file-drop"><input aria-label="Выбрать субтитры" type="file" accept=".vtt,.srt,text/vtt,application/x-subrip" multiple onChange={(event) => setSubtitles(Array.from(event.target.files ?? []))} /><span className="drop-icon">A文</span><b>Субтитры</b><small>{subtitles.length ? `${subtitles.length} файлов` : 'VTT или SRT · можно несколько'}</small></label>
          </div>
        </fieldset>
        {videos.length > 0 && <p className="format-notice">Каждое видео проверяется перед загрузкой. Несовместимые файлы преобразуются на вашем устройстве в MP4 H.264/AAC; для такого преобразования файл должен быть меньше 2 ГБ. Не закрывайте вкладку во время обработки.</p>}
        {videos.length > 0 && <ul className={`upload-file-list ${kind === 'series' ? 'upload-episode-plan' : ''}`} aria-label="Выбранные видео">{videos.map((file, index) => {
          const slot = episodeSlots[index] ?? { seasonNumber: season, episodeNumber: String(index + 1), episodeTitle: null };
          return <li className={kind === 'series' ? 'upload-file-with-slot' : ''} key={`${index}-${file.name}`}><div className={kind === 'series' ? 'new-episode-file studio-episode-file' : 'studio-film-file'}><span className="upload-file-state" aria-label={index < completed ? 'Загружен' : 'В очереди'}>{index < completed ? '✓' : String(index + 1).padStart(2, '0')}</span><span className="upload-file-name" title={file.name}>{file.name}<small>Проверка → MP4</small></span><span>{prettySize(file.size)}</span></div>{kind === 'series' && <div className="new-episode-fields"><label className="field"><span>Сезон</span><input disabled={busy || metadataBusy} type="number" min={1} max={10000} value={slot.seasonNumber} onChange={(event) => setEpisodeSlots((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, seasonNumber: event.target.value } : item))} /></label><label className="field"><span>Серия</span><input disabled={busy || metadataBusy} type="number" min={1} max={10000} value={slot.episodeNumber} onChange={(event) => setEpisodeSlots((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, episodeNumber: event.target.value } : item))} /></label><label className="field"><span>Название серии</span><input disabled={busy || metadataBusy} maxLength={300} placeholder={`Серия ${slot.episodeNumber}`} value={episodeTitle(slot)} onChange={(event) => setEpisodeSlots((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, episodeTitle: event.target.value } : item))} /></label></div>}</li>;
        })}</ul>}
        {transfer && <section className={`upload-progress upload-progress-${transfer.phase}`} aria-label="Загрузка релиза">
          <div className="upload-progress-heading"><span role="status">{transfer.label}</span><strong>{transfer.percent == null ? '…' : `${transfer.percent}%`}</strong></div>
          {transfer.fileName && <p className="upload-progress-filename" title={transfer.fileName}>{transfer.fileName}</p>}
          <progress className="upload-progress-bar" aria-label={transfer.label} max={100} value={transfer.percent ?? undefined} />
          <div className="upload-progress-details"><span>{transfer.sent != null && transfer.total != null ? `${prettySize(transfer.sent)} из ${prettySize(transfer.total)}` : transfer.phase === 'preparing' ? 'Подготовка на вашем устройстве' : transfer.phase === 'saving' ? 'Видео переданы. Ожидаем подтверждение сайта…' : ''}</span><span>{transfer.phase === 'uploading' && transfer.speed ? `${prettySize(transfer.speed)}/с` : ''}</span></div>
          {busy && transfer.phase !== 'saving' && <button type="button" className="cancel-upload" onClick={() => active.current?.abort()}>Отменить загрузку</button>}
          {transfer.phase === 'done' && <Link className="upload-catalog-link" href="/">Перейти в каталог →</Link>}
          {transfer.phase === 'done' && savedTitleId && <Link className="upload-catalog-link" href={`/studio/${savedTitleId}`}>Редактировать и добавить качество →</Link>}
        </section>}
        <div className="submit-row"><div className="form-status" role="status">{status}</div><button className="primary-button" type="submit" disabled={busy || metadataBusy || !user}>{busy ? transfer?.phase === 'preparing' ? 'Проверяю видео…' : transfer?.phase === 'saving' ? 'Сохраняю…' : 'Загружаю…' : 'Сохранить релиз →'}</button></div>
      </form>
    </section>{library.length > 0 && <section className="studio-library" id="manage"><h2>Мои загрузки</h2><div className="studio-title-list">{library.map((title) => <Link href={`/studio/${title.id}`} key={title.id}><span>{title.name}<small>{title.kind === 'series' ? 'Сериал' : 'Фильм'}{title.year ? ` · ${title.year}` : ''}</small></span><span>Редактировать ↗</span></Link>)}</div></section>}</div>
  </main>;
}
