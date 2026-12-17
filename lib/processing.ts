import { RequestError } from './request-security.ts';
import { MAX_RELEASE_FILES, uploadFileError } from './video-formats.ts';

export const JOB_STALE_MS = 90_000;
export const JOB_ACTIVE_STATES = ['queued', 'preparing', 'converting', 'uploading', 'saving'] as const;
export type JobState = typeof JOB_ACTIVE_STATES[number] | 'done' | 'error' | 'cancelled' | 'interrupted';
export type ProcessingFile = { name: string; size: number; seasonNumber: number | null; episodeNumber: number | null; episodeTitle: string | null };
export type ProcessingStatus = { id: string; titleId: string; state: JobState; percent: number | null; fileIndex: number; fileCount: number; detail: string; updatedAt: number };
export type OwnedJob = ProcessingStatus & { name: string; runId: string; kind: 'film' | 'series'; files: ProcessingFile[]; uploadIds: Array<string | null> };

export function isJobActive(state: JobState) { return (JOB_ACTIVE_STATES as readonly string[]).includes(state); }
export function visibleJobState(state: JobState, updatedAt: number, now = Date.now()): JobState {
  return isJobActive(state) && now - updatedAt > JOB_STALE_MS ? 'interrupted' : state;
}
export function processingLabel(job: Pick<ProcessingStatus, 'state' | 'fileIndex' | 'fileCount'>) {
  const labels: Record<JobState, string> = { queued: 'В очереди', preparing: 'Проверка совместимости', converting: 'Преобразование в MP4', uploading: 'Загрузка на сайт', saving: 'Проверка и сохранение', done: 'Готово к просмотру', error: 'Не удалось завершить', cancelled: 'Загрузка отменена', interrupted: 'Обработка прервана' };
  const file = job.fileCount > 1 && ['preparing', 'converting', 'uploading'].includes(job.state) ? ` · ${job.fileIndex + 1} из ${job.fileCount}` : '';
  return labels[job.state] + file;
}

export function parseProcessingFiles(value: FormDataEntryValue | null, kind: 'film' | 'series'): ProcessingFile[] {
  if (typeof value !== 'string' || value.length > MAX_RELEASE_FILES * 2048) throw new RequestError('Некорректный список видео.', 400);
  let items: unknown;
  try { items = JSON.parse(value); } catch { throw new RequestError('Некорректный список видео.', 400); }
  if (!Array.isArray(items) || !items.length || items.length > MAX_RELEASE_FILES) throw new RequestError(`Выберите от 1 до ${MAX_RELEASE_FILES} видео.`, 400);
  const slots = new Set<string>();
  return items.map((item) => {
    if (!item || typeof item !== 'object' || typeof item.name !== 'string' || item.name.length > 300 || !Number.isSafeInteger(item.size)) throw new RequestError('Некорректный видеофайл.', 400);
    const error = uploadFileError({ name: item.name, size: item.size, type: '' });
    if (error) throw new RequestError(error, 400);
    const seasonNumber = kind === 'series' ? item.seasonNumber : null;
    const episodeNumber = kind === 'series' ? item.episodeNumber : null;
    if (kind === 'series') {
      if (![seasonNumber, episodeNumber].every((n) => Number.isInteger(n) && n >= 1 && n <= 10000)) throw new RequestError('Номера сезонов и серий должны быть от 1 до 10000.', 400);
      const key = `${seasonNumber}:${episodeNumber}`;
      if (slots.has(key)) throw new RequestError('Номера серий не должны повторяться.', 400);
      slots.add(key);
    }
    if (item.episodeTitle != null && (typeof item.episodeTitle !== 'string' || item.episodeTitle.length > 300)) throw new RequestError('Некорректное название серии.', 400);
    return { name: item.name, size: item.size, seasonNumber, episodeNumber, episodeTitle: kind === 'series' ? item.episodeTitle?.trim() || `Серия ${episodeNumber}` : null };
  });
}

/** Match by identity, not picker order. Repeated filenames are consumed once. */
export function matchRetryFiles(expected: ProcessingFile[], picked: File[], uploaded: Array<string | null>, allowPartial = false): Array<File | null> {
  const remaining = [...picked];
  const result = expected.map((item, index) => {
    if (uploaded[index]) return null;
    const found = remaining.findIndex((file) => file.name === item.name && file.size === item.size);
    if (found < 0) {
      if (allowPartial) return null;
      throw new Error(`Выберите исходный файл «${item.name}» (${item.size} байт).`);
    }
    return remaining.splice(found, 1)[0];
  });
  if (allowPartial && expected.some((_, index) => !uploaded[index]) && !result.some(Boolean)) throw new Error('Выберите хотя бы один незагруженный исходный файл из этой очереди. Название и размер должны совпадать.');
  return result;
}
