import { readLimitedBytes, RequestError } from './request-security.ts';

export const MAX_POSTER_BYTES = 8 * 1024 ** 2;
export const POSTER_ACCEPT = 'image/jpeg,image/png,image/webp';

/** Never serve user-supplied HTML/SVG under a trusted image URL. */
export function posterContentType(bytes: Uint8Array): string | null {
  if (bytes.length >= 24 && bytes[0] === 137 && new TextDecoder().decode(bytes.slice(1, 8)) === 'PNG\r\n\x1a\n' && new TextDecoder().decode(bytes.slice(12, 16)) === 'IHDR') return 'image/png';
  if (bytes.length >= 12 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 20 && new TextDecoder().decode(bytes.slice(0, 4)) === 'RIFF' && new TextDecoder().decode(bytes.slice(8, 12)) === 'WEBP' && ['VP8 ', 'VP8L', 'VP8X'].includes(new TextDecoder().decode(bytes.slice(12, 16)))) return 'image/webp';
  return null;
}

export async function validatePoster(file: File) {
  if (!file.size || file.size > MAX_POSTER_BYTES) throw new RequestError('Обложка должна быть размером до 8 МБ.', 400);
  const contentType = posterContentType(new Uint8Array(await file.slice(0, 32).arrayBuffer()));
  if (!contentType) throw new RequestError('Выберите настоящую картинку JPG, PNG или WebP.', 400);
  return contentType;
}

export function allowedPosterUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) throw new RequestError('Некорректная ссылка на обложку.', 400);
  let url: URL;
  try { url = new URL(value); } catch { throw new RequestError('Некорректная ссылка на обложку.', 400); }
  const allowed = (url.hostname === 'avatars.mds.yandex.net' && url.pathname.startsWith('/get-kinopoisk-image/'))
    || (url.hostname === 'kinopoiskapiunofficial.tech' && url.pathname.startsWith('/images/posters/'))
    || (url.hostname === 'st.kp.yandex.net' && url.pathname.startsWith('/images/film'))
    || (url.hostname === 'media.myshows.me' && /^\/shows\/normal\/[a-zA-Z0-9/_-]+\.(?:jpe?g|png|webp)$/i.test(url.pathname))
    || (url.hostname === 'image.tmdb.org' && /^\/t\/p\/(?:original|w\d+)\/[a-zA-Z0-9._-]+\.(?:jpe?g|png|webp)$/i.test(url.pathname));
  if (!allowed || url.protocol !== 'https:' || url.port || url.username || url.password) throw new RequestError('Обложку с этого адреса нельзя импортировать. Выберите файл вручную.', 400);
  url.hash = '';
  return url;
}

export async function fetchPoster(value: unknown) {
  const url = allowedPosterUrl(value);
  // No redirects: even a trusted CDN must not redirect this fetch to an internal host.
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { Accept: 'image/jpeg,image/png,image/webp' } });
  if (!response.ok) { await response.body?.cancel(); throw new RequestError('Источник не отдал обложку. Выберите картинку вручную.', 422); }
  const bytes = await readLimitedBytes(response, MAX_POSTER_BYTES);
  const contentType = posterContentType(bytes);
  if (!contentType) throw new RequestError('Источник вернул не картинку. Выберите обложку вручную.', 422);
  return { bytes, contentType };
}
