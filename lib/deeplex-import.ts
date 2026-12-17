import { allowedPosterUrl } from './poster-files.ts';
import { readLimitedBytes, RequestError } from './request-security.ts';

const DIRECT_QUERY_KEYS = new Set(['cdn', 's', 'e', 'hls', 'v', 'q', 'hevc', 'vq', 'h']);
const MAX_DEEPLEX_HTML_BYTES = 768 * 1024;

export type DeeplexImportItem = {
  deeplexId: string;
  kind: 'film' | 'series';
  title: string;
  description: string | null;
  year: number | null;
  genre: string | null;
  rating: number | null;
  overviewUrl: string;
  directUrl: string;
  posterUrl: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  episodeTitle: string | null;
};

export type DeeplexOverviewMetadata = Partial<Pick<DeeplexImportItem, 'title' | 'description' | 'year' | 'genre' | 'rating' | 'posterUrl'>>;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RequestError('Некорректная запись Deeplex.', 400);
  return value as Record<string, unknown>;
}

function boundedText(value: unknown, limit: number) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw new RequestError('Некорректные метаданные Deeplex.', 400);
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text || text.length > limit) throw new RequestError('Некорректные метаданные Deeplex.', 400);
  return text;
}

function boundedNumber(value: unknown, minimum: number, maximum: number) {
  if (value == null || value === '' || value === '-') return null;
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^\d+(?:[.,]\d+)?$/.test(value.trim()) ? Number(value.trim().replace(',', '.')) : Number.NaN;
  if (!Number.isFinite(number) || number < minimum || number > maximum) throw new RequestError('Некорректные числовые метаданные Deeplex.', 400);
  return number;
}

export function canonicalDeeplexOverviewUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) throw new RequestError('Некорректная карточка Deeplex.', 400);
  let url: URL;
  try { url = new URL(value); } catch { throw new RequestError('Некорректная карточка Deeplex.', 400); }
  const match = url.pathname.match(/^\/ov\/(movie|tv)\/(\d{1,12})\/?$/);
  if (!match || url.protocol !== 'https:' || url.hostname !== 'watch.deeplex.cc' || url.port || url.username || url.password || url.search) throw new RequestError('Импортировать можно только карточки фильмов и сериалов Deeplex.', 400);
  url.hash = '';
  return { deeplexId: match[2], kind: match[1] === 'tv' ? 'series' as const : 'film' as const, url: url.toString() };
}

export function allowedDeeplexVideoUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) throw new RequestError('Некорректная видеоссылка Deeplex.', 400);
  let url: URL;
  try { url = new URL(value); } catch { throw new RequestError('Некорректная видеоссылка Deeplex.', 400); }
  const queryKeys = [...url.searchParams.keys()];
  if (url.protocol !== 'https:' || url.hostname !== 'jesus.deeplex.cc' || url.port || url.username || url.password
    || !/^\/playlist\/\d{1,12}\/?$/.test(url.pathname) || !queryKeys.length || queryKeys.length > DIRECT_QUERY_KEYS.size
    || queryKeys.some((key) => !DIRECT_QUERY_KEYS.has(key))) throw new RequestError('Видеоссылка не относится к разрешённому экспорту Deeplex.', 400);
  url.hash = '';
  return url.toString();
}

export function parseDeeplexImportItem(value: unknown): DeeplexImportItem {
  const item = record(value);
  const overview = canonicalDeeplexOverviewUrl(item.overviewUrl);
  if (item.deeplexId != null && String(item.deeplexId) !== overview.deeplexId) throw new RequestError('ID записи не совпадает с карточкой Deeplex.', 400);
  const title = boundedText(item.title, 300);
  if (!title) throw new RequestError('У записи отсутствует название.', 400);
  const posterUrl = item.poster == null ? null : allowedPosterUrl(item.poster).toString();
  const directUrl = allowedDeeplexVideoUrl(item.directUrl);
  const stream = new URL(directUrl);
  let seasonNumber: number | null = null;
  let episodeNumber: number | null = null;
  let episodeTitle: string | null = null;
  if (overview.kind === 'series') {
    seasonNumber = boundedNumber(stream.searchParams.get('s'), 1, 1000);
    episodeNumber = boundedNumber(stream.searchParams.get('e'), 1, 10000);
    if (!Number.isInteger(seasonNumber) || !Number.isInteger(episodeNumber)) throw new RequestError('У серии отсутствует корректный номер сезона или серии.', 400);
    episodeTitle = boundedText(item.episodeTitle, 300) ?? `Серия ${episodeNumber}`;
  }
  return {
    deeplexId: overview.deeplexId,
    kind: overview.kind,
    title,
    description: boundedText(item.description, 10_000),
    year: boundedNumber(item.year, 1888, 2100),
    genre: boundedText(item.genre, 300),
    rating: boundedNumber(item.rating, 0, 10),
    overviewUrl: overview.url,
    directUrl,
    posterUrl,
    seasonNumber,
    episodeNumber,
    episodeTitle,
  };
}

function decodeHtml(value: string) {
  return value.replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}

function metaContent(html: string, key: string) {
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = Object.fromEntries([...match[0].matchAll(/([:\w-]+)\s*=\s*(["'])([\s\S]*?)\2/g)].map((attribute) => [attribute[1].toLowerCase(), decodeHtml(attribute[3].trim())]));
    if (attributes.property?.toLowerCase() === key || attributes.name?.toLowerCase() === key) return attributes.content || null;
  }
  return null;
}

function jsonLdMetadata(html: string): DeeplexOverviewMetadata {
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(decodeHtml(match[1]));
      const candidates = Array.isArray(parsed) ? parsed : [parsed, ...(Array.isArray(parsed?.['@graph']) ? parsed['@graph'] : [])];
      const movie = candidates.find((item) => item && typeof item === 'object' && /movie|tvseries|tvshow/i.test(String(item['@type'] ?? '')));
      if (!movie) continue;
      const year = String(movie.datePublished ?? '').match(/(?:19|20)\d{2}/)?.[0];
      const rating = Number(movie.aggregateRating?.ratingValue);
      const genres = Array.isArray(movie.genre) ? movie.genre.join(', ') : movie.genre;
      const image = Array.isArray(movie.image) ? movie.image[0] : typeof movie.image === 'object' ? movie.image?.url : movie.image;
      return {
        title: boundedText(movie.name, 300) ?? undefined,
        description: boundedText(movie.description, 10_000) ?? undefined,
        year: year ? Number(year) : undefined,
        genre: boundedText(genres, 300) ?? undefined,
        rating: Number.isFinite(rating) && rating >= 0 && rating <= 10 ? rating : undefined,
        posterUrl: typeof image === 'string' ? image : undefined,
      };
    } catch { /* Ignore malformed optional metadata. */ }
  }
  return {};
}

export function parseDeeplexOverviewHtml(html: string): DeeplexOverviewMetadata {
  const structured = jsonLdMetadata(html);
  const year = metaContent(html, 'video:release_date')?.match(/(?:19|20)\d{2}/)?.[0];
  const title = metaContent(html, 'og:title')?.replace(/\s*[|—-]\s*Deeplex\s*$/i, '').trim();
  return {
    title: structured.title ?? title ?? undefined,
    description: structured.description ?? metaContent(html, 'og:description') ?? metaContent(html, 'description') ?? undefined,
    year: structured.year ?? (year ? Number(year) : undefined),
    genre: structured.genre,
    rating: structured.rating,
    posterUrl: structured.posterUrl ?? metaContent(html, 'og:image') ?? undefined,
  };
}

export function mergeDeeplexMetadata(item: DeeplexImportItem, metadata: DeeplexOverviewMetadata): DeeplexImportItem {
  let posterUrl = item.posterUrl;
  if (!posterUrl && metadata.posterUrl) {
    try { posterUrl = allowedPosterUrl(metadata.posterUrl).toString(); } catch { posterUrl = null; }
  }
  return {
    ...item,
    title: item.title || metadata.title || item.title,
    description: item.description ?? metadata.description ?? null,
    year: item.year ?? metadata.year ?? null,
    genre: item.genre ?? metadata.genre ?? null,
    rating: item.rating ?? metadata.rating ?? null,
    posterUrl,
  };
}

export async function fetchDeeplexOverviewMetadata(value: unknown, fetcher: typeof fetch = fetch) {
  const overview = canonicalDeeplexOverviewUrl(value);
  const response = await fetcher(overview.url, { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { Accept: 'text/html' } });
  if (!response.ok || response.status >= 300 || !/^text\/html\b/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    return {};
  }
  return parseDeeplexOverviewHtml(new TextDecoder().decode(await readLimitedBytes(response, MAX_DEEPLEX_HTML_BYTES)));
}
