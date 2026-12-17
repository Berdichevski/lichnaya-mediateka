import { NextResponse } from 'next/server';
import { readCatalog } from '@/lib/server';
import { getCurrentUser } from '@/app/own-auth';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Требуется вход в RenFlix.' }, { status: 401 });
  }
  try {
    return NextResponse.json({ titles: await readCatalog(undefined, user.userId) });
  } catch (error) {
    console.error('catalog read failed', error);
    return NextResponse.json({ titles: [], error: 'Каталог пока недоступен' }, { status: 503 });
  }
}
