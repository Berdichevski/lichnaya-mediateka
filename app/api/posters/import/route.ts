import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { fetchPoster } from '@/lib/poster-files';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { takeRateLimit } from '@/lib/rate-limits';

export const runtime = 'edge';

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  try {
    const body = await readJsonBody(request);
    const retry = await takeRateLimit('poster-import', user.userId, 20);
    if (retry) return NextResponse.json({ error: 'Слишком много запросов обложек. Попробуйте позже.' }, { status: 429, headers: { 'Retry-After': String(retry) } });
    const poster = await fetchPoster(body.url);
    return new Response(poster.bytes, { headers: { 'Content-Type': poster.contentType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof RequestError ? error.message : 'Обложка не загрузилась. Повторите попытку или выберите файл вручную.' }, { status: error instanceof RequestError ? error.status : 422 });
  }
}
