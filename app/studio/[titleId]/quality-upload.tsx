'use client';

import NativeSelect from '@/app/components/native-select';

import { useEffect, useRef, useState } from 'react';
import type { CatalogMedia, QualityVariant } from '@/lib/catalog-types';
import { inspectVideo, sameDuration } from '@/lib/video-quality';
import { uploadJson, uploadVideo } from '@/lib/upload-client';
import { prettySize, uploadFileError, VIDEO_ACCEPT } from '@/lib/video-formats';

export default function QualityUpload({ media, disabled, onBusy }: { media: CatalogMedia[]; disabled: boolean; onBusy: (value: boolean) => void }) {
  const [mediaId, setMediaId] = useState(media[0]?.id ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [qualities, setQualities] = useState<Record<string, QualityVariant[]>>(() => Object.fromEntries(media.map((item) => [item.id, item.qualities])));
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [percent, setPercent] = useState<number | null>(null);
  const [status, setStatus] = useState('');
  const controllerRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => controllerRef.current?.abort(), []);
  const selected = media.find((item) => item.id === mediaId);

  async function addQuality() {
    if (!file || !mediaId || controllerRef.current) return;
    const invalid = uploadFileError(file);
    if (invalid) { setStatus(invalid); return; }
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true); onBusy(true); setPercent(null); setStatus('Проверяю разрешение и длительность…');
    let uploadId: string | undefined;
    try {
      const { prepareCompatibleVideo } = await import('@/lib/convert-video');
      const prepared = await prepareCompatibleVideo(file, controller.signal, (progress) => {
        setPercent(progress.percent);
        setStatus(progress.mode || (progress.phase === 'loading' ? 'Проверяю совместимость…' : 'Преобразую в MP4…'));
      });
      setPercent(null); setStatus('Проверяю разрешение и длительность…');
      const [source, variant] = await Promise.all([inspectVideo(`/api/media/${mediaId}?stream=1`, controller.signal), inspectVideo(prepared, controller.signal)]);
      if (!sameDuration(source.durationSeconds, variant.durationSeconds)) throw new Error('Длительность отличается от оригинала. Нужна версия того же фильма или серии, с тем же монтажом.');
      if (variant.height >= source.height) throw new Error(`Оригинал — ${source.height}p. Выберите версию меньшего разрешения.`);
      if (qualities[mediaId]?.some((item) => item.height === variant.height)) throw new Error(`Версия ${variant.height}p уже добавлена.`);
      const session = await uploadJson<{ id: string; chunkSize: number }>('/api/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: prepared.name, size: prepared.size }), signal: controller.signal });
      uploadId = session.id;
      await uploadVideo(prepared, session.id, session.chunkSize, controller.signal, (sent) => {
        setPercent(Math.min(100, Math.floor(sent / prepared.size * 100)));
        setStatus(`Загрузка ${variant.height}p · ${prettySize(sent)} из ${prettySize(prepared.size)}`);
      });
      setSaving(true); setStatus('Сохраняю версию качества…');
      const saved = await uploadJson<{ qualities: QualityVariant[] }>(`/api/media/${mediaId}/qualities`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uploadId: session.id, ...variant }), signal: controller.signal });
      uploadId = undefined;
      setQualities((items) => ({ ...items, [mediaId]: saved.qualities }));
      setFile(null); if (inputRef.current) inputRef.current.value = '';
      setPercent(100); setStatus(`${variant.height}p добавлено — теперь доступно в плеере.`);
    } catch (error) {
      setStatus(controller.signal.aborted ? 'Загрузка отменена.' : error instanceof Error ? error.message : 'Не удалось добавить качество.');
      if (uploadId) await fetch(`/api/uploads/${uploadId}`, { method: 'DELETE', signal: AbortSignal.timeout(10000) }).catch(() => undefined);
    } finally { controllerRef.current = null; setBusy(false); setSaving(false); onBusy(false); }
  }

  return <section className="quality-editor" aria-labelledby="quality-title">
    <div className="section-heading"><div><p className="section-kicker">Воспроизведение</p><h2 id="quality-title">Версии качества</h2></div></div>
    <p className="editor-hint">Добавьте версию того же видео, например 720p или 480p. Перед загрузкой файл проверяется и при необходимости преобразуется в совместимый MP4 H.264/AAC на вашем устройстве.</p>
    <div className="quality-upload-fields">
      <label className="field"><span>Видео</span><NativeSelect value={mediaId} disabled={busy || disabled} onChange={(event) => { setMediaId(event.target.value); setStatus(''); setPercent(null); }}>{media.map((item) => <option key={item.id} value={item.id}>{item.episodeNumber ? `S${item.seasonNumber} E${item.episodeNumber} · ` : ''}{item.episodeTitle || item.fileName}</option>)}</NativeSelect></label>
      <div className="available-qualities" aria-label="Доступные версии"><span>Оригинал</span>{(qualities[mediaId] ?? []).map((quality) => <span key={quality.id}>{quality.height}p</span>)}</div>
      <label className="field"><span>Файл в меньшем разрешении</span><input ref={inputRef} type="file" accept={VIDEO_ACCEPT} disabled={busy || disabled} onChange={(event) => { setFile(event.target.files?.[0] ?? null); setPercent(null); setStatus(''); }} /></label>
      <small className="editor-hint">Длительность и монтаж должны совпадать с оригиналом. Несовместимые файлы от 2 ГБ нужно заранее подготовить в MP4 H.264/AAC.</small>
      {busy && <progress className="upload-progress-bar" aria-label="Загрузка версии качества" max={100} value={percent ?? undefined} />}
      <div className="submit-row"><p className="form-status" role="status">{status}</p><div className="editor-actions">{busy && !saving && <button type="button" className="text-button" onClick={() => controllerRef.current?.abort()}>Отменить</button>}<button type="button" className="secondary-button" disabled={!file || !selected || busy || disabled} onClick={() => void addQuality()}>{busy ? percent == null ? 'Проверяю…' : 'Загружаю…' : 'Добавить качество'}</button></div></div>
    </div>
  </section>;
}
