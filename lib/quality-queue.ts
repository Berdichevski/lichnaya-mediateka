'use client';

import { uploadJson, uploadVideo } from './upload-client';
import type { ConversionProgress } from './convert-video';

export type QualityTaskSnapshot = {
  id: string; mediaId: string; name: string; targetHeight: number | null;
  completed: number; total: number; state: 'waiting' | 'converting' | 'uploading' | 'done' | 'error';
  percent: number | null; detail: string;
};
type Task = QualityTaskSnapshot & { file: File; targets: number[]; controller: AbortController; uploadId: string | null };
const tasks = new Map<string, Task>();
const listeners = new Set<() => void>();
const empty: QualityTaskSnapshot[] = [];
let snapshot = empty;
let running = false;
let installed = false;
let paused = false;

export function subscribeQualityQueue(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function qualityQueueSnapshot() { return snapshot; }
export function qualityQueueServerSnapshot() { return empty; }
function emit() { snapshot = Array.from(tasks.values(), ({ file: _file, targets: _targets, controller: _controller, uploadId: _uploadId, ...task }) => ({ ...task })); listeners.forEach(listener => listener()); }
function changed() { window.dispatchEvent(new Event('renflix:catalog-changed')); }
function update(task: Task, values: Partial<QualityTaskSnapshot>) { Object.assign(task, values); emit(); }

async function rememberSourceDimensions(task: Task, dimensions: { sourceWidth: number; sourceHeight: number; durationSeconds: number }, signal: AbortSignal) {
  await uploadJson(`/api/media/${encodeURIComponent(task.mediaId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ width: dimensions.sourceWidth, height: dimensions.sourceHeight, durationSeconds: dimensions.durationSeconds }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  changed();
}

function installLifecycle() {
  if (installed) return;
  installed = true;
  window.addEventListener('beforeunload', event => {
    if (![...tasks.values()].some(task => ['waiting', 'converting', 'uploading'].includes(task.state))) return;
    event.preventDefault(); event.returnValue = '';
  });
}

export function enqueueBackgroundQualities(mediaId: string, file: File, name: string, targets: number[] = [360, 720]) {
  installLifecycle();
  const requested = [...new Set(targets)].filter((height) => height === 360 || height === 720).sort((a, b) => a - b);
  if (!requested.length) return false;
  const id = `${mediaId}:${file.name}:${file.size}`;
  if (tasks.has(id) || [...tasks.values()].some((task) => task.mediaId === mediaId)) return false;
  tasks.set(id, { id, mediaId, file, name, targets: requested, targetHeight: null, completed: 0, total: requested.length, state: 'waiting', percent: null, detail: 'Ожидает фоновой обработки', controller: new AbortController(), uploadId: null });
  emit();
  return true;
}

export function pauseBackgroundQualities() {
  paused = true;
  for (const task of tasks.values()) if (['converting', 'uploading'].includes(task.state)) task.controller.abort('primary-upload');
}

export function retryBackgroundQuality(id: string) {
  const task = tasks.get(id);
  if (!task || task.state !== 'error') return;
  task.controller = new AbortController(); task.uploadId = null;
  update(task, { state: 'waiting', percent: null, detail: 'Повторная попытка' });
  void runBackgroundQualityQueue();
}

export async function runBackgroundQualityQueue() {
  if (running) return;
  paused = false;
  running = true;
  try {
    for (;;) {
      if (paused) break;
      const task = [...tasks.values()].find(item => item.state === 'waiting');
      if (!task) break;
      await runTask(task);
    }
  } finally {
    running = false;
    if (!paused && [...tasks.values()].some(item => item.state === 'waiting')) queueMicrotask(() => void runBackgroundQualityQueue());
  }
}

async function runTask(task: Task) {
  const signal = task.controller.signal;
  try {
    const { prepareMediaRendition, RenditionNotNeeded } = await import('./convert-video');
    for (let index = task.completed; index < task.targets.length; index++) {
      const targetHeight = task.targets[index];
      update(task, { targetHeight, state: 'converting', percent: 0, detail: `Подготовка ${targetHeight}p` });
      let prepared;
      try {
        prepared = await prepareMediaRendition(task.file, targetHeight, signal, (progress: ConversionProgress) => update(task, { state: 'converting', percent: progress.percent, detail: progress.mode ?? `Подготовка ${targetHeight}p` }));
      } catch (error) {
        if (error instanceof RenditionNotNeeded) {
          await rememberSourceDimensions(task, error, signal);
          task.completed = index + 1;
          continue;
        }
        throw error;
      }
      await rememberSourceDimensions(task, prepared, signal);
      signal.throwIfAborted();
      update(task, { state: 'uploading', percent: 0, detail: `Отправка ${targetHeight}p` });
      const upload = await uploadJson<{ id: string; chunkSize: number }>('/api/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: prepared.file.name, size: prepared.file.size }), signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      task.uploadId = upload.id;
      await uploadVideo(prepared.file, upload.id, upload.chunkSize, signal, sent => update(task, { state: 'uploading', percent: Math.min(100, Math.floor(sent / prepared.file.size * 100)), detail: `Отправка ${targetHeight}p` }));
      await uploadJson(`/api/media/${encodeURIComponent(task.mediaId)}/qualities`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uploadId: upload.id, width: prepared.width, height: prepared.height, durationSeconds: prepared.durationSeconds, streamPackage: prepared.streamPackage }), signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]) });
      task.uploadId = null; task.completed = index + 1; changed();
    }
    update(task, { state: 'done', percent: 100, targetHeight: null, detail: 'Дополнительные качества готовы' });
    task.file = new File([], 'released');
  } catch (error) {
    if (task.uploadId) {
      await fetch(`/api/uploads/${encodeURIComponent(task.uploadId)}`, { method: 'DELETE', signal: AbortSignal.timeout(10000) }).catch(() => undefined);
      task.uploadId = null;
    }
    if (signal.aborted && signal.reason === 'primary-upload') {
      task.controller = new AbortController(); task.uploadId = null;
      update(task, { state: 'waiting', percent: null, detail: 'Приостановлено до завершения основных видео' });
      return;
    }
    update(task, { state: 'error', percent: null, detail: error instanceof Error ? error.message : 'Не удалось создать дополнительные качества.' });
  }
}
