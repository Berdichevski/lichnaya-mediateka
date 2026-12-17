import { RequestError } from './request-security.ts';

export type VideoDimensions = { width: number; height: number; durationSeconds: number };

export function qualityDimensions(value: Record<string, unknown>): VideoDimensions {
  const { width, height, durationSeconds } = value;
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isInteger(width) || !Number.isInteger(height) || width < 128 || width > 8192 || height < 144 || height > 4320 || typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 1000000) throw new RequestError('Не удалось определить разрешение и длительность видео.', 400);
  return { width, height, durationSeconds };
}

export function sameDuration(original: number, variant: number) {
  return Number.isFinite(original) && Number.isFinite(variant) && original > 0 && variant > 0 && Math.abs(original - variant) <= Math.max(2, original * .005);
}

/** Metadata only: the browser reads from a local File or authenticated Range URL. */
export async function inspectVideo(source: File | string, signal?: AbortSignal): Promise<VideoDimensions> {
  signal?.throwIfAborted();
  const video = document.createElement('video');
  const objectUrl = typeof source === 'string' ? null : URL.createObjectURL(source);
  video.preload = 'metadata';
  video.playsInline = true;
  try {
    return await new Promise<VideoDimensions>((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); video.onloadedmetadata = null; video.onerror = null; };
      const abort = () => { cleanup(); reject(new DOMException('Загрузка отменена.', 'AbortError')); };
      const timer = setTimeout(() => { cleanup(); reject(new Error('Не удалось прочитать видео. Используйте MP4 H.264/AAC.')); }, 30000);
      signal?.addEventListener('abort', abort, { once: true });
      video.onerror = () => { cleanup(); reject(new Error('Этот файл нельзя проверить в браузере. Для версии качества используйте MP4 H.264/AAC.')); };
      video.onloadedmetadata = () => {
        cleanup();
        try { resolve(qualityDimensions({ width: video.videoWidth, height: video.videoHeight, durationSeconds: video.duration })); }
        catch (error) { reject(error); }
      };
      video.src = objectUrl ?? source as string;
      video.load();
    });
  } finally { video.removeAttribute('src'); video.load(); if (objectUrl) URL.revokeObjectURL(objectUrl); }
}
