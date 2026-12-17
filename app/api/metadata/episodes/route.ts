import { env } from 'cloudflare:workers';
import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { canonicalMetadataSource, fetchMetadataText } from '@/lib/metadata-fetch';
import { readMyshows } from '@/lib/myshows-metadata';
import { parseKinopoiskEpisodePage, parseKinopoiskSeasons } from '@/lib/episode-metadata';
import { takeRateLimit } from '@/lib/rate-limits';

export const runtime = 'edge';

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Требуется вход в RenFlix.' }, { status: 401 });
  try {
    const body = await readJsonBody(request);
    const source = canonicalMetadataSource(body.url);
    const retryAfter = await takeRateLimit('episode-metadata', user.userId, 20);
    if (retryAfter) return NextResponse.json({ error: 'Слишком много запросов названий. Попробуйте позже.' }, { status: 429, headers: { 'Retry-After': String(retryAfter) } });
    if (source.provider === 'myshows') {
      const { episodes } = await readMyshows(source.showId, { includeGenres: false });
      if (!episodes.length) return NextResponse.json({ error: 'У этого сериала на MyShows пока нет названий серий. Их можно ввести вручную.' }, { status: 422 });
      return NextResponse.json({ episodes, sourceUrl: source.sourceUrl });
    }
    const { filmId } = source;
    const sourceUrl = `https://www.kinopoisk.ru/film/${filmId}/episodes/`;
    if (env.KINOPOISK_API_KEY) {
      const episodes = await fetchMetadataText(`https://kinopoiskapiunofficial.tech/api/v2.2/films/${filmId}/seasons`, { 'X-API-KEY': env.KINOPOISK_API_KEY, Accept: 'application/json' })
        .then((text) => text ? parseKinopoiskSeasons(JSON.parse(text)) : []).catch(() => []);
      if (episodes.length) return NextResponse.json({ episodes, sourceUrl });
    }
    const episodes = await fetchMetadataText(sourceUrl, { 'User-Agent': 'RenFlix/1.0 episode metadata', 'Accept-Language': 'ru-RU,ru;q=0.9' })
      .then((text) => text ? parseKinopoiskEpisodePage(text) : []).catch(() => []);
    if (episodes.length) return NextResponse.json({ episodes, sourceUrl });
    return NextResponse.json({ error: 'Кинопоиск не отдал названия серий. Замените ссылку в редакторе на страницу этого сериала в MyShows (myshows.me/view/…), затем повторите импорт.' }, { status: 422 });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('episode metadata lookup failed', error);
    return NextResponse.json({ error: 'Не удалось получить названия серий. Попробуйте позже.' }, { status: 500 });
  }
}
