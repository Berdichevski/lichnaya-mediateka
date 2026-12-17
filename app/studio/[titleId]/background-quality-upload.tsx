'use client';

import { useMemo, useRef, useState } from 'react';
import type { CatalogMedia } from '@/lib/catalog-types';
import { missingBackgroundQualities, planBackgroundQualitySources, qualityMediaLabel, type QualitySourcePlan } from '@/lib/background-quality-selection';
import { enqueueBackgroundQualities, runBackgroundQualityQueue } from '@/lib/quality-queue';
import { VIDEO_ACCEPT } from '@/lib/video-formats';

export default function BackgroundQualityUpload({ kind, media, disabled }: { kind: 'film' | 'series'; media: CatalogMedia[]; disabled: boolean }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [plan, setPlan] = useState<QualitySourcePlan<File> | null>(null);
  const [status, setStatus] = useState('');
  const complete = useMemo(() => media.filter((item) => missingBackgroundQualities(item).length === 0).length, [media]);
  const needed = media.length - complete;

  function selectFiles(files: FileList | null) {
    const next = planBackgroundQualitySources(kind, media, Array.from(files ?? []));
    setPlan(next);
    if (!files?.length) { setStatus(''); return; }
    const ready = next.matches.filter((match) => match.targets.length === 0).length;
    const pending = next.matches.length - ready;
    const messages = [
      pending ? `${pending} ${pending === 1 ? 'видео готово' : 'видео готовы'} к обработке.` : '',
      ready ? `${ready} ${ready === 1 ? 'видео уже имеет' : 'видео уже имеют'} версии 360p и 720p.` : '',
      next.unmatched.length ? `Не удалось сопоставить файлов: ${next.unmatched.length}.` : '',
    ].filter(Boolean);
    setStatus(messages.join(' '));
  }

  function start() {
    if (!plan) return;
    let queued = 0;
    let already = 0;
    let inQueue = 0;
    for (const match of plan.matches) {
      if (!match.targets.length) { already++; continue; }
      if (enqueueBackgroundQualities(match.media.id, match.file, qualityMediaLabel(match.media), match.targets)) queued++;
      else inQueue++;
    }
    if (queued) void runBackgroundQualityQueue();
    const messages = [
      queued ? `В фоновую обработку добавлено: ${queued}. Прогресс виден на странице «Загрузки».` : '',
      already ? `Пропущено готовых: ${already}. Версии 360p и 720p у них уже есть.` : '',
      inQueue ? `Уже находятся в очереди: ${inQueue}.` : '',
      plan.unmatched.length ? `Не сопоставлено: ${plan.unmatched.length}. Для сериала добавьте SxxExx в имя файла.` : '',
    ].filter(Boolean);
    setStatus(messages.join(' ') || 'Нечего обрабатывать: необходимые версии качества уже существуют.');
    setPlan(null);
    if (inputRef.current) inputRef.current.value = '';
  }

  const actionable = plan?.matches.filter((match) => match.targets.length > 0).length ?? 0;
  return <section className="quality-editor background-quality-editor" aria-labelledby="background-quality-title">
    <div className="section-heading"><div><p className="section-kicker">Фоновая обработка</p><h2 id="background-quality-title">Создать дополнительные качества</h2></div></div>
    <p className="editor-hint">Выберите исходные видео, которые уже загружены на сайт. RenFlix создаст только недостающие версии 360p и 720p в этой вкладке; оригиналы останутся доступны во время обработки.</p>
    <div className="quality-summary" aria-label="Состояние версий качества">
      <span><strong>{complete}</strong> из {media.length} готовы полностью</span>
      {needed > 0 ? <span><strong>{needed}</strong> требуют обработки или проверки оригинала</span> : <span className="quality-complete">Для всех видео нужные понижающие версии уже есть</span>}
    </div>
    <div className="quality-upload-fields">
      <label className="file-drop episode-video-drop"><input ref={inputRef} type="file" accept={VIDEO_ACCEPT} multiple={kind === 'series'} disabled={disabled || needed === 0} onChange={(event) => selectFiles(event.target.files)} /><strong>{kind === 'series' ? 'Выбрать исходные серии' : 'Выбрать исходный фильм'}</strong><small>{kind === 'series' ? 'Серии сопоставятся по S02E03 или исходному имени' : 'Можно выбрать исходный AVI, MKV, MP4, MOV или WebM'}</small></label>
      {plan && plan.matches.length > 0 && <ul className="quality-plan-list">{plan.matches.slice(0, 8).map((match) => <li key={`${match.media.id}:${match.file.name}`}><span>{qualityMediaLabel(match.media)}</span><small>{match.targets.length ? `Создать ${match.targets.map((height) => `${height}p`).join(' и ')}` : '360p и 720p уже есть'}</small></li>)}{plan.matches.length > 8 && <li><span>Ещё {plan.matches.length - 8}</span><small>файлов сопоставлено</small></li>}</ul>}
      {plan && plan.unmatched.length > 0 && <p className="quality-unmatched">Не сопоставлены: {plan.unmatched.slice(0, 3).map((file) => file.name).join(', ')}{plan.unmatched.length > 3 ? ` и ещё ${plan.unmatched.length - 3}` : ''}</p>}
      <div className="submit-row"><p className="form-status" role="status">{status || (needed === 0 ? 'Повторная обработка не требуется.' : '')}</p><button type="button" className="secondary-button" disabled={disabled || actionable === 0} onClick={start}>Создать недостающие версии</button></div>
    </div>
  </section>;
}
