import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { adminPage, readAdminOverview } from '@/lib/admin-data';
import { takeRateLimit } from '@/lib/rate-limits';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401, headers });
  if (!user.isAdmin) return NextResponse.json({ error: 'Раздел доступен только администратору.' }, { status: 403, headers });
  const params = new URL(request.url).searchParams;
  const userPage = adminPage(params.get('userPage')); const eventPage = adminPage(params.get('eventPage')); const query = params.get('query') || '';
  if (userPage == null || eventPage == null || query.length > 100) return NextResponse.json({ error: 'Некорректный фильтр.' }, { status: 400, headers });
  try {
    if (await takeRateLimit('admin-overview', user.userId, 30, 60_000)) return NextResponse.json({ error: 'Обновите данные чуть позже.' }, { status: 429, headers });
    return NextResponse.json({ overview: await readAdminOverview(userPage, eventPage, query) }, { headers });
  } catch (error) {
    console.error('admin overview failed', error);
    return NextResponse.json({ error: 'Не удалось загрузить аналитику.' }, { status: 503, headers });
  }
}
