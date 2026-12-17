import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { adminPage, readAdminUser } from '@/lib/admin-data';
import { validUploadId } from '@/lib/uploads';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request, context: { params: Promise<{ userId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401, headers });
  if (!user.isAdmin) return NextResponse.json({ error: 'Раздел доступен только администратору.' }, { status: 403, headers });
  const { userId } = await context.params;
  const page = adminPage(new URL(request.url).searchParams.get('page'));
  if (!validUploadId(userId) || page == null) return NextResponse.json({ error: 'Некорректный запрос.' }, { status: 400, headers });
  try {
    const detail = await readAdminUser(userId, page);
    return detail ? NextResponse.json({ detail }, { headers }) : NextResponse.json({ error: 'Пользователь не найден.' }, { status: 404, headers });
  } catch (error) {
    console.error('admin user detail failed', error);
    return NextResponse.json({ error: 'Не удалось загрузить историю.' }, { status: 503, headers });
  }
}
