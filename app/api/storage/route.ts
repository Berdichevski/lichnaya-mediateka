import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { getEnv } from '@/lib/server';
import { takeRateLimit } from '@/lib/rate-limits';
import { readStorageUsage } from '@/lib/storage-usage';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401, headers });
  try {
    const retryAfter = await takeRateLimit('storage-usage', user.userId, 10, 60_000);
    if (retryAfter) return NextResponse.json({ error: 'Попробуйте обновить данные чуть позже.' }, { status: 429, headers: { ...headers, 'Retry-After': String(retryAfter) } });
    const env = getEnv();
    // This is the shared library's file store, not a separate quota per profile.
    const storage = await readStorageUsage(env.FILES, env.RENFLIX_STORAGE_CAPACITY_BYTES);
    return NextResponse.json({ storage }, { headers });
  } catch (error) {
    console.error('storage usage failed', error);
    return NextResponse.json({ error: 'Не удалось получить данные хранилища.' }, { status: 503, headers });
  }
}
