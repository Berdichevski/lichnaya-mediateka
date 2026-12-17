import { readLimitedBytes, RequestError } from './request-security.ts';

export function canonicalKinopoiskUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) throw new RequestError('Укажите ссылку на Кинопоиск.', 400);
  let url: URL;
  try { url = new URL(value); } catch { throw new RequestError('Укажите ссылку на Кинопоиск.', 400); }
  const match = url.pathname.match(/^\/(film|series)\/([1-9]\d{0,11})\/?$/);
  if (url.protocol !== 'https:' || !['kinopoisk.ru', 'www.kinopoisk.ru'].includes(url.hostname) || url.port || url.username || url.password || !match) throw new RequestError('Укажите ссылку на страницу фильма на kinopoisk.ru.', 400);
  return { filmId: match[2], sourceUrl: `https://www.kinopoisk.ru/${match[1]}/${match[2]}/` };
}

export function canonicalMetadataSource(value: unknown) {
  const message = 'Укажите HTTPS-ссылку на сериал MyShows (myshows.me/view/…) или на фильм/сериал Кинопоиска.';
  if (typeof value !== 'string' || value.length > 2048) throw new RequestError(message, 400);
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new RequestError(message, 400); }
  if (['myshows.me', 'www.myshows.me'].includes(url.hostname)) {
    const match = url.pathname.match(/^\/view\/([1-9]\d{0,8})\/?$/);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || !match) throw new RequestError(message, 400);
    return { provider: 'myshows' as const, showId: Number(match[1]), sourceUrl: `https://myshows.me/view/${match[1]}/` };
  }
  try { return { provider: 'kinopoisk' as const, ...canonicalKinopoiskUrl(value.trim()) }; }
  catch { throw new RequestError(message, 400); }
}

const ALLOWED_HOSTS = new Set(['www.kinopoisk.ru', 'kinopoiskapiunofficial.tech', 'query.wikidata.org']);

export async function fetchMetadataText(url: string | URL, headers: Record<string, string> = {}, options: { timeoutMs?: number; maxBytes?: number; fetcher?: typeof fetch } = {}) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password || !ALLOWED_HOSTS.has(parsed.hostname)) throw new Error('Metadata destination is not allowed');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 6000);
  try {
    // Refuse redirects entirely: each endpoint above is already canonical.
    const response = await (options.fetcher ?? fetch)(parsed, { headers, redirect: 'manual', signal: controller.signal });
    if (!response.ok || response.redirected) { await response.body?.cancel(); return null; }
    const bytes = await readLimitedBytes(response, options.maxBytes ?? 2 * 1024 ** 2);
    return new TextDecoder().decode(bytes);
  } finally { clearTimeout(timer); }
}
