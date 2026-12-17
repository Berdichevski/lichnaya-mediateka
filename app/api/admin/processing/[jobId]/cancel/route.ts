import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { ensureSchema } from '@/lib/server';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { validUploadId } from '@/lib/uploads';
import { recordEvent } from '@/lib/activity';

export const runtime = 'edge';
const headers = { 'Cache-Control': 'private, no-store' };

export async function POST(request: Request, context: { params: Promise<{ jobId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401, headers });
  if (!user.isAdmin) return NextResponse.json({ error: 'Нет доступа.' }, { status: 403, headers });
  try {
    const body = await readJsonBody(request);
    const { jobId } = await context.params;
    if (!validUploadId(jobId) || body.confirm !== true) throw new RequestError('Подтвердите отмену.', 400);
    const { DB } = await ensureSchema();
    const job = await DB.prepare('SELECT j.title_id, t.name FROM processing_jobs j JOIN titles t ON t.id = j.title_id WHERE j.id = ? AND t.deleting_at IS NULL').bind(jobId).first<{ title_id: string; name: string }>();
    if (!job) throw new RequestError('Загрузка не найдена.', 404);
    const changed = await DB.prepare("UPDATE processing_jobs SET state = 'cancelled', detail = 'Остановлено администратором.', updated_at = ? WHERE id = ? AND state NOT IN ('done', 'saving', 'cancelled') RETURNING id").bind(Date.now(), jobId).all();
    if (!changed.results.length) throw new RequestError('Загрузка уже завершена, отменена или сохраняется. Обновите список через несколько секунд.', 409);
    await recordEvent(user.userId, 'cancel', job.title_id, job.name);
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    console.error('admin cancellation failed', error);
    return NextResponse.json({ error: 'Не удалось остановить обработку.' }, { status: 503, headers });
  }
}
