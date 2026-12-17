'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { isJobActive, type OwnedJob } from '@/lib/processing';
import { cancelProcessing, hasLocalFiles, queueSnapshot, retryProcessing, serverQueueSnapshot, subscribeQueue } from '@/lib/processing-queue';
import { VIDEO_ACCEPT, prettySize } from '@/lib/video-formats';
import ProcessingBadge from '@/app/components/processing-status';
import { qualityQueueServerSnapshot, qualityQueueSnapshot, retryBackgroundQuality, subscribeQualityQueue } from '@/lib/quality-queue';

export default function UploadsClient({ initialJobs }: { initialJobs: OwnedJob[] }) {
  const [remote, setRemote] = useState(initialJobs);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, File[]>>({});
  const [singleThread, setSingleThread] = useState<Record<string, boolean>>({});
  const local = useSyncExternalStore(subscribeQueue, queueSnapshot, serverQueueSnapshot);
  const qualities = useSyncExternalStore(subscribeQualityQueue, qualityQueueSnapshot, qualityQueueServerSnapshot);
  useEffect(() => {
    let disposed = false;
    const refresh = () => { void fetch('/api/processing').then((response) => { if (response.status === 401) throw new Error('Войдите в RenFlix заново.'); return response.ok ? response.json() as Promise<{ jobs: OwnedJob[] }> : null; }).then((data) => { if (!disposed && data) setRemote(data.jobs); }).catch((e) => { if (!disposed) setError(e instanceof Error ? e.message : 'Нет соединения.'); }); };
    refresh();
    const interval = window.setInterval(refresh, 5000);
    window.addEventListener('renflix:catalog-changed', refresh);
    return () => { disposed = true; window.clearInterval(interval); window.removeEventListener('renflix:catalog-changed', refresh); };
  }, []);
  const jobs = Array.from(new Map([...remote, ...local].map((job) => [job.id, job])).values()).sort((a, b) => b.updatedAt - a.updatedAt);
  async function act(job: OwnedJob, retry: boolean) {
    setBusy(job.id); setError('');
    try { if (retry) await retryProcessing(job, picked[job.id] ?? [], singleThread[job.id]); else await cancelProcessing(job); }
    catch (e) { setError(e instanceof Error ? e.message : 'Не удалось выполнить действие.'); }
    finally { setBusy(null); }
  }
  return <main className="studio-shell uploads-shell">
    <header className="studio-topbar">
      <div className="uploads-topbar-inner">
        <Link className="brand" href="/"><span className="brand-wordmark">RenFlix</span></Link>
        <Link className="back-link" href="/">← Каталог</Link>
      </div>
    </header>
    <div className="uploads-content">
      <div className="uploads-heading">
        <div><p className="section-kicker">На вашем устройстве</p><h1>Загрузки</h1></div>
        <Link className="secondary-button uploads-add" href="/studio">＋ Добавить</Link>
      </div>
      <p className="uploads-notice">Можно переходить по RenFlix. <strong>Не закрывайте и не обновляйте вкладку; на телефоне не блокируйте экран.</strong> Обработка идёт по очереди, чтобы не переполнять память.</p>
      {error && <p className="form-status" role="alert">{error}</p>}
      {!jobs.length && <div className="empty-state">Здесь появятся ваши загрузки.</div>}
      <div className="processing-list">{jobs.map((job) => {
        const retryable = !isJobActive(job.state) && job.state !== 'done';
        const missing = job.files.filter((_, index) => !job.uploadIds[index]);
        return <article className="processing-task" key={job.id}>
          <div className="processing-task-heading"><Link href={`/title/${job.titleId}`}><h2>{job.name}</h2></Link><span>{job.uploadIds.filter(Boolean).length} / {job.fileCount} файлов на сайте</span></div>
          <ProcessingBadge job={job} />
          {retryable && <>
            <label className="editor-hint"><input type="checkbox" checked={singleThread[job.id] ?? false} onChange={(event) => setSingleThread((all) => ({ ...all, [job.id]: event.target.checked }))} /> Совместимый режим — один поток</label>
            {missing.length > 0 && !hasLocalFiles(job.id) && <label className="field retry-files"><span>Выберите оставшиеся исходные видео</span><small>{missing.map((file) => `${file.name} (${prettySize(file.size)})`).join(', ')}</small><input type="file" multiple accept={VIDEO_ACCEPT} onChange={(event) => setPicked((all) => ({ ...all, [job.id]: Array.from(event.target.files ?? []) }))} /></label>}
            <p className="editor-hint">Можно выбрать одну серию или часть оставшихся файлов. Готовые серии не загружаются повторно. При зависании обработки включите совместимый режим. После обновления вкладки потребуется снова выбрать незавершённые исходники.</p>
          </>}
          <div className="processing-actions">
            {retryable && <button className="secondary-button" type="button" disabled={busy === job.id} onClick={() => void act(job, true)}>{busy === job.id ? 'Подождите…' : missing.length ? 'Повторить обработку' : 'Завершить загрузку'}</button>}
            {job.state !== 'done' && job.state !== 'saving' && job.state !== 'cancelled' && <button className="text-button" type="button" disabled={busy === job.id} onClick={() => void act(job, false)}>Отменить</button>}
            <Link className="back-link" href={`/title/${job.titleId}`}>{job.state === 'done' ? 'Смотреть →' : 'Открыть карточку →'}</Link>
          </div>
        </article>;
      })}</div>
      {qualities.length > 0 && <section className="processing-list" aria-labelledby="quality-jobs-heading">
        <div className="uploads-heading"><div><p className="section-kicker">После публикации</p><h2 id="quality-jobs-heading">Дополнительные качества</h2></div></div>
        {qualities.map(task => <article className="processing-task" key={task.id}>
          <div className="processing-task-heading"><h2>{task.name}</h2><span>{task.completed} / {task.total} версий</span></div>
          <div className="processing-status"><div className="processing-status-row"><span>{task.detail}</span><b>{task.percent == null ? '' : `${task.percent}%`}</b></div><div className="processing-bar"><span style={{ width: `${task.percent ?? 0}%` }} /></div></div>
          {task.state === 'error' && <div className="processing-actions"><button className="secondary-button" type="button" onClick={() => retryBackgroundQuality(task.id)}>Повторить</button></div>}
        </article>)}
      </section>}
    </div>
  </main>;
}
