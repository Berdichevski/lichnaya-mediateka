'use client';

import NativeSelect from '@/app/components/native-select';
import Link from 'next/link';

import { type FormEvent, type InputHTMLAttributes, useEffect, useRef, useState } from 'react';
import type { CatalogTitle } from '@/lib/catalog-types';
import { assertEpisodeSlotsAvailable, nextEpisodeNumber, parseEpisodeAdditions } from '@/lib/episode-additions';
import { isAvi, MAX_RELEASE_FILES, prettySize, uploadFileError, videoContentType, VIDEO_ACCEPT } from '@/lib/video-formats';
import { UploadError, uploadJson } from '@/lib/upload-client';
import { enqueueProcessing } from '@/lib/processing-queue';
import { episodeNameAt, type EpisodeName } from '@/lib/episode-metadata';
import { lookupEpisodeNames } from '@/lib/metadata-client';
import { planEpisodeFiles } from '@/lib/episode-file-slots';

type DraftEpisode = { id: string; file: File; seasonNumber: string; episodeNumber: string; episodeTitle: string | null; subtitles: File[] };
type Transfer = { phase: 'preparing' | 'uploading' | 'saving' | 'done' | 'error' | 'cancelled'; label: string; percent: number | null; fileName?: string; sent?: number; total?: number };
type Props = { title: CatalogTitle; disabled: boolean; unsavedChanges: boolean; onBusy: (value: boolean) => void; onSaved: (title: CatalogTitle) => void };
const directoryInput = { webkitdirectory: '', directory: '' } as unknown as InputHTMLAttributes<HTMLInputElement>;

export default function EpisodeUpload({ title, disabled, unsavedChanges, onBusy, onSaved }: Props) {
  const seasons = [...new Set(title.media.map((item) => item.seasonNumber ?? 1))].sort((a, b) => a - b);
  const lastSeason = seasons.at(-1) ?? 1;
  const [selection, setSelection] = useState(String(lastSeason));
  const [newSeason, setNewSeason] = useState(String(lastSeason + 1));
  const [startNumber, setStartNumber] = useState(String(nextEpisodeNumber(title.media, lastSeason)));
  const [episodes, setEpisodes] = useState<DraftEpisode[]>([]);
  const [busy, setBusy] = useState(false);
  const [namesBusy, setNamesBusy] = useState(false);
  const [importedNames, setImportedNames] = useState<{ sourceUrl: string; episodes: EpisodeName[] } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [completed, setCompleted] = useState(0);
  const [status, setStatus] = useState('');
  const [conflict, setConflict] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const active = useRef<AbortController | null>(null);
  const defaultSeasonNumber = Number(selection === 'new' ? newSeason : selection);
  const locked = busy || refreshing || namesBusy || disabled || unsavedChanges;
  const names = importedNames?.sourceUrl === title.sourceUrl ? importedNames.episodes : [];
  const episodeTitle = (episode: DraftEpisode) => episode.episodeTitle ?? episodeNameAt(names, Number(episode.seasonNumber), Number(episode.episodeNumber)) ?? '';

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!episodes.length) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [episodes.length]);

  function renumber(first: string, targetSeason = defaultSeasonNumber) {
    setStartNumber(first);
    if (Number.isInteger(Number(first)) && Number(first) > 0) {
      let next = Number(first);
      setEpisodes((items) => items.map((item) => Number(item.seasonNumber) === targetSeason ? { ...item, episodeNumber: String(next++) } : item));
    }
  }

  function chooseSeason(value: string) {
    setSelection(value);
    const targetSeason = value === 'new' ? Number(newSeason) : Number(value);
    renumber(String(value === 'new' ? 1 : nextEpisodeNumber(title.media, targetSeason)), targetSeason);
    setStatus(''); setConflict(false);
  }

  function addFiles(files: File[]) {
    if (locked || !files.length) return;
    if (episodes.length + files.length > MAX_RELEASE_FILES) { setStatus(`Не более ${MAX_RELEASE_FILES} видео за одну загрузку.`); return; }
    const invalid = files.map(uploadFileError).find(Boolean);
    if (invalid) { setStatus(invalid); return; }
    const allFiles = [...episodes.map((item) => item.file), ...files];
    const keys = allFiles.map((file) => `${file.webkitRelativePath || file.name}:${file.size}:${file.lastModified}`);
    if (new Set(keys).size !== keys.length) { setStatus('Этот файл уже выбран. Удалите повтор из набора.'); return; }
    const planned = planEpisodeFiles(files, defaultSeasonNumber, Number(startNumber), [
      ...title.media.map((item, index) => ({ seasonNumber: item.seasonNumber ?? 1, episodeNumber: item.episodeNumber ?? index + 1 })),
      ...episodes.map((item) => ({ seasonNumber: Number(item.seasonNumber), episodeNumber: Number(item.episodeNumber) })),
    ]);
    setEpisodes((items) => [...items, ...planned.map(({ file, seasonNumber, episodeNumber }) => ({ id: crypto.randomUUID(), file, seasonNumber: String(seasonNumber), episodeNumber: String(episodeNumber), episodeTitle: null, subtitles: [] }))]);
    const detectedSeasons = [...new Set(planned.map((item) => item.seasonNumber))].sort((a, b) => a - b);
    setCompleted(0); setTransfer(null);
    setStatus(detectedSeasons.length > 1 ? `Распознаны сезоны: ${detectedSeasons.join(', ')}. Проверьте номера перед загрузкой.` : '');
  }

  function addFolder(files: File[]) {
    const videos = files.filter((file) => videoContentType(file.name) || isAvi(file));
    if (!videos.length) { setStatus('В выбранной папке нет поддерживаемых видеофайлов.'); return; }
    addFiles(videos);
  }

  async function importNames() {
    if (locked || active.current) return;
    if (!title.sourceUrl) { setStatus('Укажите ссылку на сериал в MyShows выше и сохраните её.'); return; }
    const controller = new AbortController();
    active.current = controller; setNamesBusy(true); onBusy(true); setStatus('Получаю названия серий…');
    try {
      const names = await lookupEpisodeNames(title.sourceUrl, controller.signal);
      setImportedNames({ sourceUrl: title.sourceUrl, episodes: names });
      setStatus('Названия загружены. Они подставляются по сезону и номеру; ваши правки сохраняются.');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Не удалось получить названия.'); }
    finally { active.current = null; setNamesBusy(false); onBusy(false); }
  }

  async function refreshTitle() {
    if (locked || active.current) return;
    const controller = new AbortController();
    active.current = controller; setRefreshing(true); onBusy(true);
    try {
      const data = await uploadJson<{ title: CatalogTitle }>(`/api/library/${title.id}`, { signal: controller.signal });
      onSaved(data.title); setConflict(false); setStatus('Данные обновлены. Проверьте сезон и номера выбранных серий.');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Не удалось обновить данные.'); }
    finally { active.current = null; setRefreshing(false); onBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || active.current) return;
    let additions;
    try {
      additions = parseEpisodeAdditions(JSON.stringify(episodes.map((episode) => ({ uploadId: episode.id, seasonNumber: Number(episode.seasonNumber), episodeNumber: Number(episode.episodeNumber), episodeTitle: episodeTitle(episode) }))));
      assertEpisodeSlotsAvailable(additions, title.media);
      const subtitles = episodes.flatMap((episode) => episode.subtitles);
      if (subtitles.length > MAX_RELEASE_FILES || subtitles.some((file) => !file.size || file.size > 2 * 1024 ** 2 || file.name.length > 300 || !/\.(srt|vtt)$/i.test(file.name)) || subtitles.reduce((sum, file) => sum + file.size, 0) > 6 * 1024 ** 2) throw new Error(`Субтитры SRT/VTT: до 2 МБ на файл, до 6 МБ и ${MAX_RELEASE_FILES} файлов за раз.`);
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Проверьте выбранные серии.'); return; }
    const controller = new AbortController();
    const version = title.updatedAt;
    active.current = controller; setBusy(true); onBusy(true); setCompleted(0); setConflict(false); setAuthRequired(false); setStatus('');
    setTransfer({ phase: 'preparing', label: 'Проверка сериала', percent: null });
    try {
      // Avoid transferring large videos from an editor that is already stale.
      const latest = await uploadJson<{ title: CatalogTitle }>(`/api/library/${title.id}`, { signal: controller.signal });
      if (latest.title.updatedAt !== version) throw new UploadError('Сериал уже изменили. Обновите данные редактора перед загрузкой.', 409);
      const form = new FormData();
      form.set('titleId', title.id); form.set('updatedAt', String(version));
      form.set('files', JSON.stringify(episodes.map((episode) => ({ name: episode.file.name, size: episode.file.size, seasonNumber: Number(episode.seasonNumber), episodeNumber: Number(episode.episodeNumber), episodeTitle: episodeTitle(episode) }))));
      episodes.forEach((episode, index) => episode.subtitles.forEach((subtitle) => form.append(`subtitles:${index}`, subtitle)));
      await enqueueProcessing(form, episodes.map((episode) => episode.file), controller.signal, (loaded, total) => setTransfer({ phase: 'preparing', label: 'Сохраняю карточку загрузки', percent: total ? Math.floor(loaded / total * 100) : null, fileName: '' }));
      const queuedSeasons = [...new Set(episodes.map((episode) => Number(episode.seasonNumber)))].sort((a, b) => a - b);
      setTransfer({ phase: 'preparing', label: queuedSeasons.length > 1 ? `Сезоны ${queuedSeasons.join(', ')} добавлены в очередь` : `Сезон ${queuedSeasons[0]} добавлен в очередь`, percent: 0 });
      setStatus('Серии появятся в каталоге после завершения обработки. Открыть очередь можно в разделе «Загрузки».');
      setEpisodes([]);
    } catch (error) {
      const cancelled = controller.signal.aborted;
      setTransfer((value) => ({ phase: cancelled ? 'cancelled' : 'error', label: cancelled ? 'Загрузка отменена' : 'Очередь не создана', percent: value?.percent ?? null }));
      setStatus(cancelled ? 'Файлы остались в форме. Можно повторить загрузку.' : error instanceof Error ? error.message : 'Не удалось добавить серии.');
      setConflict(error instanceof UploadError && error.status === 409);
      setAuthRequired(error instanceof UploadError && error.status === 401);
    } finally { active.current = null; setBusy(false); onBusy(false); }
  }

  return <section className="episode-upload-panel" aria-labelledby="episode-upload-title">
    <div className="section-heading"><div><p className="section-kicker">Пополнить сериал</p><h2 id="episode-upload-title">Добавить серии</h2></div></div>
    {unsavedChanges && <p className="editor-hint" role="status">Сначала сохраните изменения выше, затем добавьте новые серии.</p>}
    <div className="episode-heading"><p className="editor-hint">Названия берутся по сохранённой ссылке. Для MyShows укажите его ссылку в редакторе выше.</p><button className="secondary-button" type="button" disabled={locked} onClick={() => void importNames()}>{namesBusy ? 'Загружаю названия…' : 'Названия по ссылке'}</button></div>
    <form onSubmit={submit} aria-busy={busy || refreshing || namesBusy}>
      <fieldset className="upload-fields" disabled={locked}>
        <div className="form-grid">
          <label className="field"><span>Сезон по умолчанию</span><NativeSelect value={selection} onChange={(event) => chooseSeason(event.target.value)}>{seasons.map((season) => <option key={season} value={String(season)}>Сезон {season}</option>)}{!seasons.length && <option value="1">Сезон 1</option>}<option value="new">＋ Создать новый сезон</option></NativeSelect></label>
          {selection === 'new' && <label className="field"><span>Номер нового сезона</span><input type="number" min={1} max={10000} required value={newSeason} onChange={(event) => setNewSeason(event.target.value)} /></label>}
          <label className="field"><span>Номер первой серии</span><input type="number" min={1} max={10000} required value={startNumber} onChange={(event) => renumber(event.target.value)} /></label>
        </div>
        <p className="editor-hint">Имена вида S02E03 и папки «Season 2»/«Сезон 2» распознаются автоматически. Сезон и серию каждого файла можно поправить ниже.</p>
        <label className="file-drop episode-video-drop"><input aria-label="Выбрать новые серии" type="file" accept={VIDEO_ACCEPT} multiple onChange={(event) => { addFiles(Array.from(event.target.files ?? [])); event.currentTarget.value = ''; }} /><span className="drop-icon">＋</span><b>{episodes.length ? 'Добавить ещё файлы' : 'Выбрать видеофайлы серий'}</b><small>До {MAX_RELEASE_FILES} файлов за раз · MP4, AVI, WebM, MOV, MKV</small></label>
        <label className="file-drop episode-video-drop"><input aria-label="Выбрать папку с сезонами" type="file" accept={VIDEO_ACCEPT} multiple {...directoryInput} onChange={(event) => { addFolder(Array.from(event.target.files ?? [])); event.currentTarget.value = ''; }} /><span className="drop-icon">▦</span><b>Выбрать папку с сезонами</b><small>Файлы из вложенных папок попадут в один пакет</small></label>
        {episodes.length > 0 && <ol className="new-episode-list">{episodes.map((episode, index) => <li className="new-episode-item" key={episode.id}>
          <div className="new-episode-file"><span className="upload-file-state">{index < completed ? '✓' : index + 1}</span><span className="upload-file-name">{episode.file.name}<small>{prettySize(episode.file.size)}</small></span><button className="text-button" type="button" aria-label={`Убрать ${episode.file.name}`} onClick={() => { setEpisodes((items) => items.filter((item) => item.id !== episode.id)); setCompleted(0); }}>Убрать</button></div>
          <div className="new-episode-fields"><label className="field"><span>Сезон</span><input type="number" min={1} max={10000} required value={episode.seasonNumber} onChange={(event) => setEpisodes((items) => items.map((item) => item.id === episode.id ? { ...item, seasonNumber: event.target.value } : item))} /></label><label className="field"><span>Номер серии</span><input type="number" min={1} max={10000} required value={episode.episodeNumber} onChange={(event) => setEpisodes((items) => items.map((item) => item.id === episode.id ? { ...item, episodeNumber: event.target.value } : item))} /></label><label className="field"><span>Название серии</span><input maxLength={300} placeholder={`Серия ${episode.episodeNumber}`} value={episodeTitle(episode)} onChange={(event) => setEpisodes((items) => items.map((item) => item.id === episode.id ? { ...item, episodeTitle: event.target.value } : item))} /></label></div>
          <label className="field new-episode-subtitles"><span>Субтитры этой серии <small>необязательно</small></span><input type="file" accept=".srt,.vtt,text/vtt,application/x-subrip" multiple onChange={(event) => { const files = Array.from(event.target.files ?? []); setEpisodes((items) => items.map((item) => item.id === episode.id ? { ...item, subtitles: files } : item)); }} /><small>{episode.subtitles.length ? episode.subtitles.map((file) => file.name).join(', ') : 'SRT/VTT · до 2 МБ на файл'}</small></label>
        </li>)}</ol>}
      </fieldset>
      {episodes.length > 0 && <p className="format-notice">Каждая серия проверяется перед загрузкой. Несовместимое видео преобразуется на вашем устройстве в MP4 H.264/AAC; для преобразования нужен файл меньше 2 ГБ. Не закрывайте вкладку.</p>}
      {transfer && <section className={`upload-progress upload-progress-${transfer.phase}`} aria-label="Загрузка новых серий"><div className="upload-progress-heading"><span role="status">{transfer.label}</span><strong>{transfer.percent == null ? '…' : `${transfer.percent}%`}</strong></div>{transfer.fileName && <p className="upload-progress-filename">{transfer.fileName}</p>}<progress className="upload-progress-bar" aria-label={transfer.label} max={100} value={transfer.percent ?? undefined} /><div className="upload-progress-details"><span>{transfer.sent != null && transfer.total != null ? `${prettySize(transfer.sent)} из ${prettySize(transfer.total)}` : transfer.phase === 'saving' ? 'Ожидаем подтверждение сайта…' : ''}</span></div>{busy && transfer.phase !== 'saving' && <button className="cancel-upload" type="button" onClick={() => active.current?.abort()}>Отменить загрузку</button>}{transfer.phase === 'done' && <Link className="upload-catalog-link" href={`/title/${title.id}`}>Открыть сериал →</Link>}</section>}
      <div className="submit-row"><div className="form-status" role="status">{status}{authRequired && <Link className="conflict-link" href={`/auth?return_to=${encodeURIComponent(`/studio/${title.id}`)}`}>Войти в RenFlix →</Link>}</div><div className="editor-actions">{conflict && <button className="text-button" type="button" disabled={locked} onClick={() => void refreshTitle()}>{refreshing ? 'Обновляю…' : 'Обновить данные'}</button>}<button className="primary-button" type="submit" disabled={locked || !episodes.length}>{busy ? transfer?.phase === 'saving' ? 'Сохраняю…' : 'Загружаю…' : 'Добавить серии'}</button></div></div>
    </form>
  </section>;
}
