import { getCurrentUser } from '@/app/own-auth';
import { NextResponse } from 'next/server';
import { ensureSchema } from '@/lib/server';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { validUploadId } from '@/lib/uploads';

export const runtime = 'edge';

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ progress: {} }, { status: 401 });
  const runtime = await ensureSchema();
  const mediaId = new URL(request.url).searchParams.get('mediaId');
  const query = mediaId
    ? runtime.DB.prepare('SELECT media_id, position_seconds, duration_seconds, updated_at FROM progress WHERE user_id = ?1 AND media_id = ?2').bind(user.userId, mediaId)
    : runtime.DB.prepare('SELECT media_id, position_seconds, duration_seconds, updated_at FROM progress WHERE user_id = ?1 ORDER BY updated_at DESC').bind(user.userId);
  const result = await query.all();
  const progress: Record<string, { positionSeconds: number; durationSeconds: number; updatedAt: number }> = {};
  for (const row of result.results as Array<Record<string, unknown>>) {
    progress[String(row.media_id)] = {
      positionSeconds: Number(row.position_seconds),
      durationSeconds: Number(row.duration_seconds),
      updatedAt: Number(row.updated_at),
    };
  }
  return NextResponse.json({ progress });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите, чтобы сохранять прогресс.' }, { status: 401 });
  try {
    const body = await readJsonBody(request);
    if (typeof body.mediaId !== 'string' || !validUploadId(body.mediaId)) return NextResponse.json({ error: 'Некорректное видео.' }, { status: 400 });
    const position = Math.round(Number(body.positionSeconds));
    const duration = Math.round(Number(body.durationSeconds));
    if (![position, duration].every((value) => Number.isSafeInteger(value) && value >= 0)) return NextResponse.json({ error: 'Некорректное время просмотра.' }, { status: 400 });
    const runtime = await ensureSchema();
    const saved = await runtime.DB.prepare(`
      INSERT INTO progress (user_id, media_id, position_seconds, duration_seconds, updated_at)
      SELECT ?1, id, ?3, ?4, ?5 FROM media WHERE id = ?2
      ON CONFLICT (user_id, media_id) DO UPDATE SET
        position_seconds = excluded.position_seconds,
        duration_seconds = excluded.duration_seconds,
        updated_at = excluded.updated_at
    `).bind(user.userId, body.mediaId, duration ? Math.min(position, duration) : position, duration, Date.now()).run();
    if (!saved.meta.changes) return NextResponse.json({ error: 'Видео не найдено.' }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('progress save failed', error);
    return NextResponse.json({ error: 'Не удалось сохранить прогресс.' }, { status: 500 });
  }
}
