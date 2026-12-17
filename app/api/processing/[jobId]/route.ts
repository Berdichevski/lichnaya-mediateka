import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { ensureSchema } from '@/lib/server';
import { getJob, ownedJob } from '@/lib/processing-server';
import { isJobActive, visibleJobState, type JobState } from '@/lib/processing';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { validUploadId } from '@/lib/uploads';
import { takeRateLimit } from '@/lib/rate-limits';
import { parseStreamPackage } from '@/lib/media-package';
import { publishProcessingFiles } from '@/lib/publish-processing';

export const runtime = 'edge';
type Context = { params: Promise<{ jobId: string }> };

export async function GET(_request: Request, context: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  try {
    const { jobId } = await context.params;
    if (!validUploadId(jobId)) throw new RequestError('Загрузка не найдена.', 404);
    return NextResponse.json({ job: ownedJob(await getJob(jobId, user.userId, user.isAdmin)) });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Не удалось получить загрузку.' }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  try {
    const { jobId } = await context.params;
    if (!validUploadId(jobId)) throw new RequestError('Загрузка не найдена.', 404);
    const body = await readJsonBody(request);
    if (await takeRateLimit('processing-update', user.userId, 1200)) throw new RequestError('Слишком много обновлений. Подождите.', 429);
    const row = await getJob(jobId, user.userId, user.isAdmin);
    const { DB } = await ensureSchema();
    if (row.state === 'done') return NextResponse.json({ job: ownedJob(row) });
    if (body.runId !== row.run_id) throw new RequestError('Эта загрузка уже перезапущена в другой вкладке.', 409);
    const now = Date.now();
    if (body.action === 'cancel') {
      if (row.state === 'saving') throw new RequestError('Сохранение уже началось или завершено.', 409);
      const result = await DB.prepare("UPDATE processing_jobs SET state = 'cancelled', detail = 'Загрузка отменена.', updated_at = ? WHERE id = ? AND run_id = ? AND state NOT IN ('done', 'saving', 'cancelled') RETURNING id").bind(now, jobId, row.run_id).all();
      if (!result.results.length) throw new RequestError('Загрузка уже изменилась. Обновите список.', 409);
    } else if (body.action === 'restart') {
      if (isJobActive(visibleJobState(row.state, row.updated_at))) throw new RequestError('Обработка ещё идёт в другой вкладке. Не запускайте её повторно.', 409);
      if (typeof body.newRunId !== 'string' || !validUploadId(body.newRunId)) throw new RequestError('Некорректный повтор загрузки.', 400);
      const ids = JSON.parse(row.upload_ids_json) as Array<string | null>;
      const ready = await DB.prepare(`SELECT u.id FROM uploads u WHERE u.user_id = ? AND u.id IN (SELECT value FROM json_each(?))
        AND (u.state = 'ready' OR (u.state = 'used' AND u.release_id = ? AND EXISTS (SELECT 1 FROM media m WHERE m.id = u.id AND m.title_id = ?)))`)
        .bind(user.userId, row.upload_ids_json, row.title_id, row.title_id).all<{ id: string }>();
      const readyIds = new Set(ready.results.map((item) => item.id));
      const usable = ids.map((id) => id && readyIds.has(id) ? id : null);
      const storedManifests = JSON.parse(row.stream_manifests_json || '[]') as Array<unknown | null>;
      const usableManifests = usable.map((id, index) => id ? storedManifests[index] ?? null : null);
      const result = await DB.prepare(`UPDATE processing_jobs SET run_id = ?, state = 'queued', percent = NULL, file_index = 0, detail = '', upload_ids_json = ?, stream_manifests_json = ?, updated_at = ? WHERE id = ? AND run_id = ? AND updated_at = ? AND state != 'done'
        AND NOT EXISTS (SELECT 1 FROM processing_jobs other WHERE other.title_id = processing_jobs.title_id AND other.id != processing_jobs.id AND other.state NOT IN ('done', 'cancelled'))
        AND EXISTS (SELECT 1 FROM titles WHERE id = processing_jobs.title_id AND (owner_id = ? OR ? = 1) AND deleting_at IS NULL) RETURNING id`)
        .bind(body.newRunId, JSON.stringify(usable), JSON.stringify(usableManifests), now, jobId, row.run_id, row.updated_at, user.userId, Number(user.isAdmin)).all();
      if (!result.results.length) throw new RequestError('Задача уже обновилась или у сериала есть другая загрузка. Обновите список.', 409);
      await DB.prepare("UPDATE uploads SET updated_at = ? WHERE user_id = ? AND state = 'ready' AND id IN (SELECT value FROM json_each(?))")
        .bind(now, user.userId, JSON.stringify(usable)).run();
      const restarted = await getJob(jobId, user.userId, user.isAdmin);
      const completedIndexes = usable.flatMap((id, index) => id ? [index] : []);
      if (completedIndexes.length) await publishProcessingFiles(restarted, completedIndexes, user);
    } else if (body.action === 'file') {
      if (!isJobActive(row.state) || row.state === 'saving') throw new RequestError('Загрузка уже остановлена или сохраняется.', 409);
      const job = ownedJob(row);
      const index = body.index;
      const id = body.uploadId;
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= job.fileCount || typeof id !== 'string' || !validUploadId(id) || job.uploadIds.some((value, i) => i !== index && value === id)) throw new RequestError('Некорректное видео.', 400);
      if (job.uploadIds[index] && job.uploadIds[index] !== id) throw new RequestError('Видео уже загружено.', 409);
      if (job.uploadIds[index] === id) {
        // A lost HTTP response must not reject a file already moved to 'used'.
        // Reuse the persisted manifest; the publisher rechecks owner and title.
        await publishProcessingFiles(row, [index], user);
        return NextResponse.json({ job: ownedJob(await getJob(jobId, user.userId, user.isAdmin)) });
      }
      const file = await DB.prepare("SELECT id, size_bytes FROM uploads WHERE id = ? AND user_id = ? AND state = 'ready'").bind(id, user.userId).first<{ id: string; size_bytes: number }>();
      if (!file) throw new RequestError('Видео ещё не готово или принадлежит другому пользователю.', 409);
      let streamPackage = null;
      if (body.streamPackage != null) {
        try { streamPackage = parseStreamPackage(body.streamPackage, Number(file.size_bytes)); }
        catch { throw new RequestError('Медиадорожки повреждены. Повторите обработку исходного файла.', 400); }
      }
      job.uploadIds[index] = id;
      const manifests = JSON.parse(row.stream_manifests_json || '[]') as Array<unknown | null>;
      while (manifests.length < job.fileCount) manifests.push(null);
      manifests[index] = streamPackage;
      const result = await DB.prepare("UPDATE processing_jobs SET upload_ids_json = ?, stream_manifests_json = ?, updated_at = ? WHERE id = ? AND run_id = ? AND upload_ids_json = ? AND stream_manifests_json = ? AND state NOT IN ('done', 'error', 'cancelled', 'saving') RETURNING id")
        .bind(JSON.stringify(job.uploadIds), JSON.stringify(manifests), now, jobId, row.run_id, row.upload_ids_json, row.stream_manifests_json).all();
      if (!result.results.length) throw new RequestError('Список загруженных видео изменился. Повторите запрос.', 409);
      await publishProcessingFiles(await getJob(jobId, user.userId, user.isAdmin), [index], user);
    } else if (body.action === 'status') {
      const state = body.state as JobState;
      if ((!isJobActive(state) && !['error', 'cancelled'].includes(state)) || !isJobActive(row.state) && state !== 'cancelled') throw new RequestError('Некорректный статус загрузки.', 409);
      if (row.state === 'saving' && state !== 'saving') throw new RequestError('Сохранение уже началось. Дождитесь результата.', 409);
      const percent = body.percent == null ? null : body.percent;
      const index = body.fileIndex;
      if (percent != null && (typeof percent !== 'number' || !Number.isInteger(percent) || percent < 0 || percent > 100) || typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= JSON.parse(row.files_json).length || typeof body.detail !== 'string' || body.detail.length > 300) throw new RequestError('Некорректный прогресс.', 400);
      const result = await DB.prepare("UPDATE processing_jobs SET state = ?, percent = ?, file_index = ?, detail = ?, updated_at = ? WHERE id = ? AND run_id = ? AND state = ? RETURNING id")
        .bind(state, percent, index, body.detail, now, jobId, row.run_id, row.state).all();
      if (!result.results.length) throw new RequestError('Загрузка уже изменилась.', 409);
      // A long conversion must not age its already-uploaded files out of the
      // normal abandoned-upload cleanup window.
      await DB.prepare("UPDATE uploads SET updated_at = ? WHERE user_id = ? AND state = 'ready' AND id IN (SELECT value FROM json_each(?))").bind(now, user.userId, row.upload_ids_json).run();
    } else throw new RequestError('Неизвестное действие.', 400);
    return NextResponse.json({ job: ownedJob(await getJob(jobId, user.userId, user.isAdmin)) });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('processing update failed', error);
    return NextResponse.json({ error: 'Не удалось обновить загрузку.' }, { status: 500 });
  }
}
