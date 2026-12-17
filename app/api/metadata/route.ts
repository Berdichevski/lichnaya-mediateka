import { env } from 'cloudflare:workers';
import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { canonicalMetadataSource, fetchMetadataText } from '@/lib/metadata-fetch';
import { readMyshows } from '@/lib/myshows-metadata';
import { takeRateLimit } from '@/lib/rate-limits';

export const runtime = 'edge';

type ParsedMetadata = {
  title: string | null;
  description: string | null;
  year: number | null;
  rating: number | null;
  genre: string | null;
  kind: 'film' | 'series';
  posterUrl: string | null;
  sourceUrl: string;
  notice?: string | null;
};

function decodeHtml(value: string) {
  return value.replace(/&(#x?[0-9a-f]+|amp|quot|apos|lt|gt|nbsp);/gi, (_, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'nbsp') return ' ';
    const numeric = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : lower.startsWith('#') ? Number.parseInt(lower.slice(1), 10) : NaN;
    return Number.isFinite(numeric) ? String.fromCodePoint(numeric) : _;
  }).replace(/\s+/g, ' ').trim();
}

function attrs(source: string) {
  const result: Record<string, string> = {};
  for (const match of source.matchAll(/([\w:-]+)\s*=\s*["']([^"']*)["']/gi)) result[match[1].toLowerCase()] = decodeHtml(match[2]);
  return result;
}

function readMeta(html: string, names: string[]) {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  for (const match of html.matchAll(/<meta\b([^>]+)>/gi)) {
    const values = attrs(match[1]);
    const key = values.property?.toLowerCase() ?? values.name?.toLowerCase() ?? values.itemprop?.toLowerCase();
    if (key && wanted.has(key) && values.content) return values.content;
  }
  return null;
}

function readTitleTag(html: string) {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  return match ? decodeHtml(match[1]) : null;
}

function readKinopoiskRating(html: string) {
  const visibleText = decodeHtml(html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' '));
  const match = visibleText.match(/Рейтинг Кинопоиска\s*(\d{1,2}(?:[.,]\d+)?)/i)
    ?? visibleText.match(/(\d{1,2}(?:[.,]\d+)?)\s*Рейтинг Кинопоиска/i);
  const value = Number.parseFloat((match?.[1] ?? '').replace(',', '.'));
  return Number.isFinite(value) && value >= 0 && value <= 10 ? value : null;
}

function jsonLdObjects(html: string) {
  const objects: Array<Record<string, unknown>> = [];
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(match[1].trim()) as unknown;
      const values = Array.isArray(parsed) ? parsed : [parsed];
      for (const value of values) {
        if (!value || typeof value !== 'object') continue;
        const record = value as Record<string, unknown>;
        const graph = Array.isArray(record['@graph']) ? record['@graph'] : [];
        objects.push(record, ...graph.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object')));
      }
    } catch {
      // A page may contain several JSON-LD blocks, some of which are not valid JSON.
    }
  }
  return objects;
}

function asText(value: unknown): string {
  if (typeof value === 'string') return decodeHtml(value);
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join(', ');
  if (value && typeof value === 'object' && 'name' in value) return asText((value as { name?: unknown }).name);
  if (value && typeof value === 'object' && 'url' in value) return asText((value as { url?: unknown }).url);
  return '';
}

function parseMetadata(html: string, sourceUrl: string): ParsedMetadata {
  const objects = jsonLdObjects(html);
  const structured = objects.find((item) => {
    const type = asText(item['@type']).toLowerCase();
    return type.includes('movie') || type.includes('series') || type.includes('creativework');
  }) ?? {};
  const aggregate = structured.aggregateRating && typeof structured.aggregateRating === 'object' ? structured.aggregateRating as Record<string, unknown> : {};
  const title = asText(structured.name) || readMeta(html, ['og:title', 'twitter:title']) || readTitleTag(html);
  const description = asText(structured.description) || readMeta(html, ['og:description', 'description']);
  const date = asText(structured.dateCreated) || asText(structured.datePublished) || asText(structured.releaseDate);
  const yearValue = date.match(/\b(19|20)\d{2}\b/)?.[0] ?? readMeta(html, ['datePublished', 'release_date']);
  const ratingRaw = asText(aggregate.ratingValue) || readMeta(html, ['ratingValue', 'rating', 'og:rating']);
  const structuredRating = Number.parseFloat(String(ratingRaw).replace(',', '.'));
  const ratingNumber = Number.isFinite(structuredRating) ? structuredRating : readKinopoiskRating(html);
  const type = `${asText(structured['@type'])} ${asText(structured.numberOfSeasons)}`.toLowerCase();
  const genre = asText(structured.genre) || readMeta(html, ['genre', 'og:genre']);
  const poster = asText(structured.image) || readMeta(html, ['og:image', 'twitter:image']);
  return {
    title: title || null,
    description: description || null,
    year: yearValue ? Number(yearValue) : null,
    rating: ratingNumber != null && Number.isFinite(ratingNumber) ? Math.round(ratingNumber * 10) / 10 : null,
    genre: genre || null,
    kind: type.includes('series') || type.includes('tv') ? 'series' : 'film',
    posterUrl: poster || null,
    sourceUrl,
  };
}

async function readFromKinopoiskApi(filmId: string, sourceUrl: string): Promise<ParsedMetadata | null> {
  const apiKey = env.KINOPOISK_API_KEY;
  if (!apiKey) return null;
  const text = await fetchMetadataText(`https://kinopoiskapiunofficial.tech/api/v2.2/films/${filmId}`, { 'X-API-KEY': apiKey, Accept: 'application/json' });
  if (!text) return null;
  const data = JSON.parse(text) as Record<string, unknown>;
  const genres = Array.isArray(data.genres) ? data.genres.map((item) => asText(item)).filter(Boolean).join(', ') : '';
  const rating = Number(data.ratingKinopoisk);
  const type = asText(data.type).toLowerCase();
  return {
    title: asText(data.nameRu) || asText(data.nameOriginal) || asText(data.nameEn) || null,
    description: asText(data.description) || asText(data.shortDescription) || null,
    year: Number(data.year) || null,
    rating: Number.isFinite(rating) ? Math.round(rating * 10) / 10 : null,
    genre: genres || null,
    kind: type.includes('tv') || type.includes('series') ? 'series' : 'film',
    posterUrl: asText(data.posterUrl) || null,
    sourceUrl,
  };
}

async function readFromWikidata(filmId: string, sourceUrl: string): Promise<ParsedMetadata | null> {
  const query = `
    SELECT ?item ?itemLabel ?itemDescription ?date ?genreLabel ?instanceLabel WHERE {
      ?item wdt:P2603 "${filmId}".
      OPTIONAL { ?item wdt:P577 ?date. }
      OPTIONAL { ?item wdt:P136 ?genre. }
      OPTIONAL { ?item wdt:P31 ?instance. }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "ru,en". }
    }
    LIMIT 40
  `;
  const endpoint = new URL('https://query.wikidata.org/sparql');
  endpoint.searchParams.set('format', 'json');
  endpoint.searchParams.set('query', query);
  const text = await fetchMetadataText(endpoint, { Accept: 'application/sparql-results+json', 'User-Agent': 'RenFlix/1.0 metadata lookup' });
  if (!text) return null;
  const data = JSON.parse(text) as { results?: { bindings?: Array<Record<string, { value?: string }>> } };
  const rows = data.results?.bindings ?? [];
  if (!rows.length) return null;
  const first = rows[0];
  const genres = Array.from(new Set(rows.map((row) => row.genreLabel?.value).filter((value): value is string => Boolean(value)))).slice(0, 5);
  const years = rows.map((row) => row.date?.value?.match(/\b(19|20)\d{2}\b/)?.[0]).filter((value): value is string => Boolean(value)).map(Number);
  const instance = rows.map((row) => row.instanceLabel?.value ?? '').join(' ').toLowerCase();
  return {
    title: first.itemLabel?.value ?? null,
    description: first.itemDescription?.value ?? null,
    year: years.length ? Math.min(...years) : null,
    rating: null,
    genre: genres.length ? genres.join(', ') : null,
    kind: instance.includes('телесериал') || instance.includes('television series') || instance.includes('tv series') ? 'series' : 'film',
    posterUrl: null,
    sourceUrl,
    notice: 'Основные данные загружены из открытой базы. Рейтинг Кинопоиска можно указать вручную.',
  };
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Требуется вход в RenFlix.' }, { status: 401 });
  }
  try {
    const body = await readJsonBody(request);
    const source = canonicalMetadataSource(body.url);
    const retryAfter = await takeRateLimit('metadata', user.userId, 20);
    if (retryAfter) return NextResponse.json({ error: 'Слишком много запросов метаданных. Попробуйте позже.' }, { status: 429, headers: { 'Retry-After': String(retryAfter) } });

    if (source.provider === 'myshows') return NextResponse.json(await readMyshows(source.showId));
    const { filmId, sourceUrl } = source;

    const apiMetadata = await readFromKinopoiskApi(filmId, sourceUrl).catch(() => null);
    if (apiMetadata?.title) return NextResponse.json({ metadata: apiMetadata });

    const pageMetadata = await fetchMetadataText(sourceUrl, { 'User-Agent': 'Mozilla/5.0 (compatible; RenFlix metadata bot/1.0)', 'Accept-Language': 'ru-RU,ru;q=0.9' })
      .then((text) => text ? parseMetadata(text, sourceUrl) : null)
      .catch(() => null);
    if (pageMetadata?.title && pageMetadata.title.toLowerCase() !== 'yandex') return NextResponse.json({ metadata: pageMetadata });

    const openMetadata = await readFromWikidata(filmId, sourceUrl).catch(() => null);
    if (openMetadata?.title) return NextResponse.json({ metadata: openMetadata });
    return NextResponse.json({ error: 'Метаданные для этой страницы не найдены. Поля можно заполнить вручную.' }, { status: 422 });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('metadata lookup failed', error);
    return NextResponse.json({ error: 'Не удалось получить страницу. Проверьте ссылку и попробуйте ещё раз.' }, { status: 400 });
  }
}
