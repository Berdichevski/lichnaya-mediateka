import { parseMyshowsEpisodes } from './episode-metadata.ts';
import type { ParsedMetadata } from './metadata-client.ts';
import { allowedPosterUrl } from './poster-files.ts';
import { readLimitedBytes, RequestError } from './request-security.ts';

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

function plainText(value: unknown, maxLength: number) {
  if (typeof value !== 'string') return '';
  const entities: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—', laquo: '«', raquo: '»', hellip: '…' };
  return value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
      if (!entity.startsWith('#')) return entities[entity.toLowerCase()] ?? match;
      const point = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '';
    }).replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

export function parseMyshowsMetadata(value: unknown, showId: number, genreList: unknown = []) {
  const show = record(value);
  if (show.id !== showId) throw new RequestError('Сериал не найден на MyShows. Проверьте ссылку.', 422);
  const title = plainText(show.title, 300) || plainText(show.titleOriginal, 300);
  if (!title) throw new RequestError('MyShows не отдал название сериала. Попробуйте позже.', 422);
  const descriptionText = plainText(show.description, 10000);
  // MyShows serves Russian metadata by default. Do not replace a Russian
  // description with an English-only fallback when a translation is missing.
  const description = /[а-яё]/i.test(descriptionText) ? descriptionText : null;
  const genres = Array.isArray(genreList) ? genreList.map(record) : [];
  const genreIds = Array.isArray(show.genreIds) ? show.genreIds : [];
  const genre = genres.filter((item) => genreIds.includes(item.id)).map((item) => plainText(item.title, 70)).filter(Boolean).slice(0, 5).join(', ').slice(0, 300) || null;
  const validRating = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 10 ? Math.round(value * 10) / 10 : null;
  const kinopoiskRating = validRating(show.kinopoiskRating);
  const rating = kinopoiskRating ?? validRating(show.imdbRating);
  let posterUrl: string | null = null;
  try { posterUrl = allowedPosterUrl(show.image).href; } catch { /* A missing/untrusted image never replaces an existing cover. */ }
  const metadata: ParsedMetadata = {
    title, description, genre, kind: 'series',
    year: typeof show.year === 'number' && Number.isInteger(show.year) && show.year >= 1800 && show.year <= 2200 ? show.year : null,
    rating, posterUrl, sourceUrl: `https://myshows.me/view/${showId}/`,
    notice: `Данные из MyShows.${description ? '' : ' Русского описания нет — заполните его вручную; прежнее описание сохранено.'}${rating == null ? '' : ` Рейтинг: ${kinopoiskRating != null ? 'Кинопоиск' : 'IMDb'}.`} Проверьте поля и сохраните изменения.`,
  };
  return { metadata, episodes: parseMyshowsEpisodes(show.episodes, showId) };
}

type Options = { fetcher?: typeof fetch; timeoutMs?: number; maxBytes?: number; includeGenres?: boolean };

async function requestMyshows(method: 'shows.GetById' | 'shows.Genres', params: Record<string, unknown>, options: Options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
  try {
    // Fixed public read-only RPC endpoint. Never forward the visitor's headers,
    // cookies, an arbitrary RPC method, or a user-provided URL.
    const response = await (options.fetcher ?? fetch)('https://api.myshows.me/v2/rpc/', {
      method: 'POST', redirect: 'manual', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Accept-Language': 'ru', 'User-Agent': 'RenFlix/1.0 metadata import' },
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 }),
    });
    if (!response.ok || response.redirected) { await response.body?.cancel(); throw new Error('MyShows unavailable'); }
    const json = record(JSON.parse(new TextDecoder().decode(await readLimitedBytes(response, options.maxBytes ?? 2 * 1024 ** 2))));
    if (json.error || json.jsonrpc !== '2.0' || json.id !== 1 || !('result' in json)) throw new Error('Invalid MyShows response');
    return json.result;
  } finally { clearTimeout(timer); }
}

export async function readMyshows(showId: number, options: Options = {}) {
  if (!Number.isInteger(showId) || showId < 1 || showId > 999999999) throw new RequestError('Некорректный номер сериала MyShows.', 400);
  try {
    const [show, genres] = await Promise.all([
      requestMyshows('shows.GetById', { showId, withEpisodes: true }, options),
      options.includeGenres === false ? [] : requestMyshows('shows.Genres', {}, options).catch(() => []),
    ]);
    return parseMyshowsMetadata(show, showId, genres);
  } catch (error) {
    if (error instanceof RequestError && error.status === 422) throw error;
    throw new RequestError('MyShows сейчас не отдал данные. Проверьте ссылку или попробуйте позже; введённые поля сохранены.', 422);
  }
}
