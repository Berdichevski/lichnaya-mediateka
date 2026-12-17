import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { ensureSchema } from '@/lib/server';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { takeRateLimit } from '@/lib/rate-limits';
import { recordEvent, recordPresence } from '@/lib/activity';
import { validUploadId } from '@/lib/uploads';

export const runtime = 'edge';
const headers = { 'Cache-Control': 'private, no-store' };
const surfaces = new Set(['catalog', 'title', 'watch', 'studio', 'profile', 'uploads', 'admin']);

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401, headers });
  try {
    const body = await readJsonBody(request);
    if (typeof body.surface !== 'string' || !surfaces.has(body.surface) || body.event != null && body.event !== 'play') throw new RequestError('Некорректное событие.', 400);
    if (body.surface === 'admin' && !user.isAdmin) throw new RequestError('Нет доступа.', 403);
    if (await takeRateLimit('activity', user.userId, 60, 60_000)) return new NextResponse(null, { status: 429, headers });
    if (body.event === 'play') {
      if (body.surface !== 'watch' || typeof body.mediaId !== 'string' || !validUploadId(body.mediaId)) throw new RequestError('Некорректное видео.', 400);
      const { DB } = await ensureSchema();
      const title = await DB.prepare('SELECT t.id, t.name FROM media m JOIN titles t ON t.id = m.title_id WHERE m.id = ? AND t.deleting_at IS NULL').bind(body.mediaId).first<{ id: string; name: string }>();
      if (!title) throw new RequestError('Видео не найдено.', 404);
      await recordEvent(user.userId, 'play', title.id, title.name);
    } else await recordEvent(user.userId, 'visit');
    await recordPresence(user.userId, body.surface);
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    console.error('activity update failed', error);
    return NextResponse.json({ error: 'Не удалось записать активность.' }, { status: 503, headers });
  }
}
