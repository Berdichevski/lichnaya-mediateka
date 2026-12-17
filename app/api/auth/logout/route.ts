import { NextResponse } from 'next/server';
import { clearSessionCookie, deleteCurrentSession } from '@/app/own-auth';
import { requestOriginAllowed } from '@/lib/request-security';

export const runtime = 'edge';

export async function POST(request: Request) {
  if (!requestOriginAllowed(request)) return NextResponse.json({ error: 'Выполните выход на сайте RenFlix.' }, { status: 403 });
  await deleteCurrentSession();
  const response = NextResponse.json({ ok: true });
  clearSessionCookie(response, new URL(request.url).protocol === 'https:');
  return response;
}
