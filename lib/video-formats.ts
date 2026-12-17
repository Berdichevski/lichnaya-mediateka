export const VIDEO_ACCEPT = '.mp4,.m4v,.webm,.mov,.mkv,.avi,video/mp4,video/webm,video/quicktime,video/x-matroska,video/x-msvideo,video/avi';
export const MAX_CONVERSION_BYTES = 2 * 1024 ** 3;
/** @deprecated Use MAX_CONVERSION_BYTES. */
export const MAX_AVI_BYTES = MAX_CONVERSION_BYTES;
export const MAX_VIDEO_BYTES = 20 * 1024 ** 3;
export const UPLOAD_CHUNK_BYTES = 8 * 1024 ** 2;
export const MAX_RELEASE_FILES = 130;

const contentTypes: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm',
  mov: 'video/quicktime', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
};

export function videoContentType(name: string) {
  return contentTypes[name.split('.').pop()?.toLowerCase() ?? ''] ?? null;
}

export function isAvi(file: { name: string; type?: string }) {
  return /\.avi$/i.test(file.name) || /^(video\/(x-msvideo|avi|msvideo)|application\/x-troff-msvideo)$/i.test(file.type ?? '');
}

export function prettySize(bytes: number) {
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export function uploadFileError(file: { name: string; size: number; type?: string }) {
  if (!file.size) return `Файл «${file.name}» пуст.`;
  if (!videoContentType(file.name) && !isAvi(file)) return `Формат «${file.name}» не поддерживается. Выберите MP4, WebM, MOV, MKV или AVI.`;
  if (file.size > MAX_VIDEO_BYTES) return `Файл «${file.name}» превышает лимит 20 ГБ.`;
  return null;
}
