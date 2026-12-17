import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { ensureSchema } from '@/lib/server';
import { getJob, ownedJob } from '@/lib/processing-server';
import { isJobActive } from '@/lib/processing';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { validUploadId } from '@/lib/uploads';
import { canManageTitle } from '@/lib/admin-access';
import { recordEvent } from '@/lib/activity';
import { publishProcessingFiles } from '@/lib/publish-processing';

export const runtime = 'edge';

export async function POST(request: Request, context: { params: Promise<{ jobId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  let committed = false;
  let currentJob: { id: string; runId: string } | null = null;
  try {
    const { jobId } = await context.params;
    if (!validUploadId(jobId)) throw new RequestError('Загрузка не найдена.', 404);
    const body = await readJsonBody(request);
    const row = await getJob(jobId, user.userId, user.isAdmin);
    if (row.state === 'done') return NextResponse.json({ job: ownedJob(row) });
    if (row.state === 'saving') throw new RequestError('Сохранение ещё выполняется. Проверьте статус через несколько секунд.', 409);
    if (body.runId !== row.run_id || !isJobActive(row.state)) throw new RequestError('Загрузка остановлена или перезапущена.', 409);
    const job = ownedJob(row);
    const ids = job.uploadIds;
    if (ids.some((id) => !id || !validUploadId(id)) || new Set(ids).size !== ids.length) throw new RequestError('Дождитесь загрузки всех видео.', 409);
    const { DB } = await ensureSchema();
    const title = await DB.prepare('SELECT kind, owner_id, updated_at FROM titles WHERE id = ? AND deleting_at IS NULL').bind(job.titleId).first<{ kind: string; owner_id: string; updated_at: number }>();
    if (!title || !canManageTitle(user, title.owner_id) || title.kind !== job.kind) throw new RequestError('Тип релиза изменился. Проверьте редактор.', 409);
    const lock = await DB.prepare("UPDATE processing_jobs SET state = 'saving', updated_at = ? WHERE id = ? AND run_id = ? AND state IN ('queued', 'preparing', 'converting', 'uploading') RETURNING id").bind(Date.now(), jobId, row.run_id).all();
    if (!lock.results.length) throw new RequestError('Загрузка уже остановлена.', 409);
    currentJob = { id: jobId, runId: row.run_id };
    await publishProcessingFiles(row, job.files.map((_file, index) => index), user);
    const now = Date.now();
    const result = await DB.prepare(`UPDATE processing_jobs SET state = 'done', percent = 100, detail = '', updated_at = ?
      WHERE id = ? AND run_id = ? AND state = 'saving'
      AND (SELECT COUNT(*) FROM media WHERE title_id = ? AND id IN (SELECT value FROM json_each(processing_jobs.upload_ids_json))) = json_array_length(processing_jobs.files_json)
      RETURNING id`).bind(now, jobId, row.run_id, job.titleId).all();
    if (!result.results.length) throw new RequestError('Не все серии опубликованы. Повторите завершение загрузки.', 409);
    committed = true;
    await recordEvent(user.userId, 'ready', job.titleId, job.name);
    return NextResponse.json({ job: ownedJob(await getJob(jobId, user.userId, user.isAdmin)) });
  } catch (error) {
    // A client cannot mark a video playable. Only the validated publication helper can.
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('processing completion failed', error);
    return NextResponse.json({ error: 'Не удалось завершить загрузку. Уже переданные видео сохранены для повтора.' }, { status: 500 });
  } finally {
    if (!committed && currentJob) {
      const { DB } = await ensureSchema();
      await DB.prepare("UPDATE processing_jobs SET state = 'error', detail = 'Не удалось сохранить. Повторите завершение загрузки.', updated_at = ? WHERE id = ? AND run_id = ? AND state = 'saving'").bind(Date.now(), currentJob.id, currentJob.runId).run().catch(() => undefined);
    }
  }
}
