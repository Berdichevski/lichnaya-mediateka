'use client';

import { UploadError, uploadBody, uploadJson, uploadVideo } from './upload-client';
import { isJobActive, matchRetryFiles, type OwnedJob, type JobState } from './processing';
import type { PreparedMedia } from './convert-video';

type Task = { job: OwnedJob; files: Array<File | null>; singleThread?: boolean; controller: AbortController; sync: Promise<unknown>; lastSync: number; pendingUpload: { index: number; prepared: PreparedMedia; upload: { id: string; chunkSize: number } | null } | null };
const tasks = new Map<string, Task>();
const listeners = new Set<() => void>();
const empty: OwnedJob[] = [];
let snapshot = empty;
let running = false;
let installed = false;

export function subscribeQueue(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function queueSnapshot() { return snapshot; }
export function serverQueueSnapshot() { return empty; }
export function hasLocalFiles(id: string) { return Boolean(tasks.get(id)?.files.some(Boolean)); }
function emit() { snapshot = Array.from(tasks.values(), (task) => ({ ...task.job })); listeners.forEach((listener) => listener()); }
function changed() { window.dispatchEvent(new Event('renflix:catalog-changed')); }

function patch(task: Task, body: Record<string, unknown>) {
  const work = task.sync.catch(() => undefined).then(() => uploadJson<{ job: OwnedJob }>(`/api/processing/${task.job.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, runId: task.job.runId }), signal: AbortSignal.timeout(15000),
  }));
  task.sync = work;
  return work;
}
function syncStatus(task: Task) {
  task.lastSync = Date.now();
  const { state, percent, fileIndex, detail } = task.job;
  return patch(task, { action: 'status', state, percent, fileIndex, detail });
}
function report(task: Task, state: JobState, percent: number | null, detail = '') {
  const transition = task.job.state !== state;
  task.job = { ...task.job, state, percent, detail: detail.slice(0, 300), updatedAt: Date.now() };
  emit();
  if (transition || Date.now() - task.lastSync >= 4000) {
    void syncStatus(task).catch((error) => {
      if (error instanceof UploadError && [401, 403, 404, 409].includes(error.status) && isJobActive(task.job.state) && task.job.state !== 'saving') task.controller.abort(error);
    });
  }
}

function installLifecycle() {
  if (installed) return;
  installed = true;
  window.addEventListener('beforeunload', (event) => {
    if (!Array.from(tasks.values()).some((task) => isJobActive(task.job.state))) return;
    event.preventDefault(); event.returnValue = '';
  });
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    for (const task of tasks.values()) {
      if (!isJobActive(task.job.state) || task.job.state === 'saving') continue;
      void fetch(`/api/processing/${task.job.id}`, { method: 'PATCH', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'status', runId: task.job.runId, state: 'error', percent: task.job.percent, fileIndex: task.job.fileIndex, detail: 'Вкладка закрыта или обновлена. Выберите исходные файлы, чтобы продолжить.' }) }).catch(() => undefined);
    }
  });
  // Includes waiting tasks: their source files are still held by this tab.
  window.setInterval(() => {
    for (const task of tasks.values()) if (isJobActive(task.job.state) && Date.now() - task.lastSync >= 15000) void syncStatus(task).catch(() => undefined);
  }, 15000);
}

async function retryNetwork<T>(work: () => Promise<T>) {
  for (let attempt = 0; ; attempt++) {
    try { return await work(); }
    catch (error) {
      if (attempt >= 2 || error instanceof UploadError && error.status > 0 && error.status < 500 && ![408, 429].includes(error.status)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
}

export async function enqueueProcessing(form: FormData, files: File[], signal: AbortSignal, onProgress: (loaded: number, total: number | null) => void) {
  installLifecycle();
  const { pauseBackgroundQualities } = await import('./quality-queue');
  pauseBackgroundQualities();
  form.set('jobId', crypto.randomUUID());
  form.set('runId', crypto.randomUUID());
  const { job } = await retryNetwork(() => uploadBody<{ job: OwnedJob }>('/api/processing', 'POST', form, signal, onProgress));
  tasks.set(job.id, { job, files: [...files], controller: new AbortController(), sync: Promise.resolve(), lastSync: Date.now(), pendingUpload: null });
  emit(); changed(); void runQueue();
  return job;
}

async function runQueue() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const task = Array.from(tasks.values()).find((item) => item.job.state === 'queued');
      if (!task) break;
      await runTask(task);
    }
  } finally {
    running = false;
    const { runBackgroundQualityQueue } = await import('./quality-queue');
    void runBackgroundQualityQueue();
  }
}

async function runTask(task: Task) {
  const signal = task.controller.signal;
  let wakeLock: WakeLockSentinel | undefined;
  const keepAwake = async () => {
    if (document.visibilityState === 'visible' && !signal.aborted && (!wakeLock || wakeLock.released)) {
      try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* Advisory, not required. */ }
    }
  };
  document.addEventListener('visibilitychange', keepAwake);
  void keepAwake();
  try {
    for (let index = 0; index < task.job.files.length; index++) {
      signal.throwIfAborted();
      if (task.job.uploadIds[index]) { task.files[index] = null; if (task.pendingUpload?.index === index) task.pendingUpload = null; continue; }
      task.job.fileIndex = index;
      let file = task.files[index];
      if (!file) continue; // Partial recovery never invents completion for absent files.
      const original = file;
      const { prepareMediaPackage } = await import('./convert-video');
      const prepared = task.pendingUpload?.index === index ? task.pendingUpload.prepared : await prepareMediaPackage(file, signal, (progress) => report(task, progress.phase === 'loading' ? 'preparing' : 'converting', progress.percent, progress.mode ?? ''), task.singleThread);
      if (task.pendingUpload?.index !== index) task.pendingUpload = { index, prepared, upload: null };
      file = prepared.file;
      signal.throwIfAborted();
      report(task, 'uploading', 0);
      const checkpoint = task.pendingUpload!;
      const resume = Boolean(checkpoint.upload);
      if (!checkpoint.upload) checkpoint.upload = await uploadJson<{ id: string; chunkSize: number }>('/api/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: file.name, size: file.size }), signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      const upload = checkpoint.upload;
      const size = file.size;
      const start = performance.now();
      try { await uploadVideo(file, upload.id, upload.chunkSize, signal, (sent) => {
        const seconds = (performance.now() - start) / 1000;
        const speed = seconds > 1 ? ` · ${(sent / seconds / 1024 ** 2).toFixed(1)} МБ/с` : '';
        report(task, 'uploading', Math.min(100, Math.floor(sent / size * 100)), `${Math.round(sent / 1024 ** 2)} / ${Math.round(size / 1024 ** 2)} МБ${speed}`);
      }, resume); } catch (error) {
        // A day-old temporary upload may have expired. Keep the converted file
        // so the next retry creates storage without encoding again.
        if (error instanceof UploadError && error.status === 404) checkpoint.upload = null;
        throw error;
      }
      signal.throwIfAborted();
      const saved = await retryNetwork(() => patch(task, { action: 'file', index, uploadId: upload.id, streamPackage: prepared.streamPackage }));
      task.job.uploadIds = saved.job.uploadIds;
      const { enqueueBackgroundQualities } = await import('./quality-queue');
      enqueueBackgroundQualities(upload.id, original, `${task.job.name} · ${task.job.files[index]?.episodeTitle ?? `файл ${index + 1}`}`);
      task.pendingUpload = null;
      // Free source bytes once their complete MP4 has been acknowledged by D1.
      task.files[index] = null;
      file = null;
      emit(); changed();
    }
    signal.throwIfAborted();
    if (task.job.uploadIds.some((id) => !id)) throw new Error('Выбранные серии сохранены. Для продолжения выберите оставшиеся исходные файлы.');
    task.job = { ...task.job, state: 'saving', percent: null, detail: '', updatedAt: Date.now() };
    emit();
    await task.sync.catch(() => undefined);
    const { job } = await completeProcessing(task);
    task.job = job; task.files = []; emit(); changed();
  } catch (error) {
    const reason = signal.aborted && signal.reason instanceof UploadError ? signal.reason : error;
    const cancelled = signal.aborted && !(signal.reason instanceof UploadError);
    task.job = { ...task.job, state: cancelled ? 'cancelled' : 'error', detail: (cancelled ? 'Вы можете повторить загрузку.' : reason instanceof Error ? reason.message : 'Не удалось завершить загрузку.').slice(0, 300), updatedAt: Date.now() };
    await syncStatus(task).catch(() => undefined);
    if (cancelled && task.pendingUpload?.upload) {
      // Only this attempt's incomplete, unassociated upload is discarded.
      await fetch(`/api/uploads/${task.pendingUpload.upload.id}`, { method: 'DELETE', signal: AbortSignal.timeout(10000) }).catch(() => undefined);
      task.pendingUpload.upload = null;
    }
    emit(); changed();
  } finally {
    document.removeEventListener('visibilitychange', keepAwake);
    await wakeLock?.release().catch(() => undefined);
  }
}

async function completeProcessing(task: Task) {
  for (;;) {
    try {
      return await retryNetwork(() => uploadJson<{ job: OwnedJob }>(`/api/processing/${task.job.id}/complete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId: task.job.runId }), signal: AbortSignal.timeout(60000) }));
    } catch (error) {
      if (!(error instanceof UploadError) || error.status !== 409) throw error;
      const latest = await uploadJson<{ job: OwnedJob }>(`/api/processing/${task.job.id}`, { signal: AbortSignal.timeout(15000) });
      if (latest.job.state === 'done') return latest;
      if (latest.job.state !== 'saving') throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

export async function cancelProcessing(job: OwnedJob) {
  const task = tasks.get(job.id);
  if (job.state === 'saving') return;
  if (task && isJobActive(task.job.state) && task.job.state !== 'queued') { task.controller.abort(); return; }
  if (!task) {
    const result = await uploadJson<{ job: OwnedJob }>(`/api/processing/${job.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel', runId: job.runId }), signal: AbortSignal.timeout(15000) });
    changed();
    return result.job;
  }
  const temporary = task;
  temporary.job = { ...temporary.job, state: 'cancelled', detail: 'Загрузка отменена.', updatedAt: Date.now() };
  const result = await syncStatus(temporary);
  if (task) { task.job = result.job; task.controller.abort(); emit(); }
  changed();
}

export async function retryProcessing(job: OwnedJob, picked: File[] = [], singleThread?: boolean) {
  installLifecycle();
  const previous = tasks.get(job.id);
  if (previous && isJobActive(previous.job.state)) throw new Error('Эта загрузка уже выполняется.');
  const available = [...(previous?.files.filter((file): file is File => Boolean(file)) ?? []), ...picked];
  matchRetryFiles(job.files, available, job.uploadIds, true);
  const result = await uploadJson<{ job: OwnedJob }>(`/api/processing/${job.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'restart', runId: job.runId, newRunId: crypto.randomUUID() }), signal: AbortSignal.timeout(15000) });
  const task: Task = { job: result.job, files: [], singleThread: singleThread ?? previous?.singleThread, controller: new AbortController(), sync: Promise.resolve(), lastSync: Date.now(), pendingUpload: previous?.pendingUpload ?? null };
  try { task.files = matchRetryFiles(task.job.files, available, task.job.uploadIds, true); }
  catch (error) { task.job.state = 'error'; task.job.detail = error instanceof Error ? error.message.slice(0, 300) : 'Выберите исходные файлы.'; await syncStatus(task).catch(() => undefined); changed(); throw error; }
  tasks.set(job.id, task); emit(); changed(); void runQueue();
}
