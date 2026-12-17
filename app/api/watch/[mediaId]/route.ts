import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { readWatchPayload } from '@/lib/watch-data';
import { validUploadId } from '@/lib/uploads';

export const runtime = 'edge';

export async function GET(_request: Request, context: { params: Promise<{ mediaId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  const { mediaId } = await context.params;
  if (!validUploadId(mediaId)) return NextResponse.json({ error: 'Видео не найдено.' }, { status: 404 });
  const payload = await readWatchPayload(mediaId, user);
  if (!payload.media) return NextResponse.json({ error: 'Видео не найдено.' }, { status: 404 });
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store' } });
}
