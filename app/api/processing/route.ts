import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { ensureSchema, srtToVtt } from '@/lib/server';
import { getJob, ownedJob, readOwnJobRows, type StoredSubtitle } from '@/lib/processing-server';
import { parseProcessingFiles } from '@/lib/processing';
import { readLimitedForm, RequestError } from '@/lib/request-security';
import { titleFields } from '@/lib/title-metadata';
import { validatePoster } from '@/lib/poster-files';
import { validUploadId } from '@/lib/uploads';
import { assertEpisodeSlotsAvailable } from '@/lib/episode-additions';
import { takeRateLimit } from '@/lib/rate-limits';
import { canManageTitle } from '@/lib/admin-access';
import { recordEvent } from '@/lib/activity';
import { MAX_RELEASE_FILES } from '@/lib/video-formats';
import { publishProcessingFiles } from '@/lib/publish-processing';

export const runtime = 'edge';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  const rows = await readOwnJobRows(user.userId, user.isAdmin);
  for (const row of rows) {
    if (!row.has_unpublished || ['done', 'cancelled'].includes(row.state)) continue;
    const ids = JSON.parse(row.upload_ids_json) as Array<string | null>;
    const indexes = ids.flatMap((id, index) => id ? [index] : []);
    if (indexes.length) {
      try { await publishProcessingFiles(row, indexes, user); }
      catch (error) { console.error('incremental publication failed', row.id, error); }
    }
  }
  return NextResponse.json({ jobs: rows.map(ownedJob) });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  const keys: string[] = [];
  let committed = false;
  try {
    const form = await readLimitedForm(request);
    const id = String(form.get('jobId') ?? '');
    const runId = String(form.get('runId') ?? '');
    if (!validUploadId(id) || !validUploadId(runId)) throw new RequestError('Некорректная загрузка.', 400);
    const { DB, FILES } = await ensureSchema();
    const previous = await DB.prepare('SELECT user_id FROM processing_jobs WHERE id = ?').bind(id).first<{ user_id: string }>();
    if (previous) {
      if (previous.user_id !== user.userId) throw new RequestError('Загрузка не найдена.', 404);
      return NextResponse.json({ job: ownedJob(await getJob(id, user.userId, user.isAdmin)) });
    }
    if (await takeRateLimit('processing-create', user.userId, 30)) throw new RequestError('Слишком много новых загрузок. Попробуйте позже.', 429);
    const existingId = String(form.get('titleId') ?? '');
    if (existingId && !validUploadId(existingId)) throw new RequestError('Сериал не найден.', 404);
    const existing = existingId ? await DB.prepare('SELECT id, name, kind, owner_id, updated_at FROM titles WHERE id = ? AND deleting_at IS NULL').bind(existingId).first<{ id: string; name: string; kind: 'series' | 'film'; owner_id: string; updated_at: number }>() : null;
    if (existingId && !existing) throw new RequestError('Сериал не найден.', 404);
    if (existing && !canManageTitle(user, existing.owner_id)) throw new RequestError('Нет доступа к редактированию сериала.', 403);
    if (existing && existing.kind !== 'series') throw new RequestError('Добавлять серии можно только к сериалу.', 400);
    if (existing && Number(form.get('updatedAt')) !== existing.updated_at) throw new RequestError('Сериал изменился. Обновите редактор перед загрузкой.', 409);
    const fields = existing ? null : titleFields(form);
    const kind = existing?.kind ?? fields!.kind;
    const files = parseProcessingFiles(form.get('files'), kind);
    if (existing) {
      const media = await DB.prepare('SELECT season_number AS seasonNumber, episode_number AS episodeNumber FROM media WHERE title_id = ?').bind(existing.id).all<{ seasonNumber: number; episodeNumber: number }>();
      assertEpisodeSlotsAvailable(files, media.results);
    }
    const titleId = existing?.id ?? crypto.randomUUID();
    let posterKey: string | null = null;
    const poster = form.get('poster');
    if (poster instanceof File && poster.size) {
      if (existing) throw new RequestError('Обложку меняйте в редакторе.', 400);
      const contentType = await validatePoster(poster);
      posterKey = `posters/${titleId}/${crypto.randomUUID()}`;
      keys.push(posterKey);
      await FILES.put(posterKey, poster.stream(), { httpMetadata: { contentType } });
    }
    const subtitles: StoredSubtitle[] = [];
    let subtitleBytes = 0;
    for (const [key, value] of form.entries()) {
      if (key === 'poster') continue;
      if (!(value instanceof File) && !key.startsWith('subtitles:')) continue;
      const indexText = key.slice('subtitles:'.length);
      const index = Number(indexText);
      if (!key.startsWith('subtitles:') || !/^\d+$/.test(indexText) || index >= files.length || !(value instanceof File) || !value.size || value.name.length > 300 || !/\.(srt|vtt)$/i.test(value.name)) throw new RequestError('Прикрепите субтитры SRT/VTT к конкретному видео.', 400);
      subtitleBytes += value.size;
      if (value.size > 2 * 1024 ** 2 || subtitleBytes > 6 * 1024 ** 2 || subtitles.length >= MAX_RELEASE_FILES) throw new RequestError(`Субтитры: до 2 МБ на файл, 6 МБ и ${MAX_RELEASE_FILES} файлов всего.`, 400);
      const subtitleId = crypto.randomUUID();
      const fileKey = `subtitles/jobs/${id}/${subtitleId}.vtt`;
      keys.push(fileKey);
      await FILES.put(fileKey, srtToVtt(await value.text()), { httpMetadata: { contentType: 'text/vtt; charset=utf-8' } });
      subtitles.push({ index, id: subtitleId, key: fileKey, label: value.name.replace(/\.(srt|vtt)$/i, ''), language: (value.name.match(/\.([a-z]{2,3})\.(?:srt|vtt)$/i)?.[1] ?? 'ru').toLowerCase() });
    }
    const now = Date.now();
    // Admission and placeholder creation are one transaction. Concurrent tabs
    // cannot reserve the same title or exceed the user's bounded queue.
    const statements = [DB.prepare(`INSERT INTO processing_jobs (id, title_id, user_id, kind, run_id, files_json, subtitles_json, upload_ids_json, stream_manifests_json, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE (SELECT COUNT(*) FROM processing_jobs WHERE user_id = ? AND state NOT IN ('done', 'cancelled')) < 5
      AND NOT EXISTS (SELECT 1 FROM processing_jobs WHERE title_id = ? AND state NOT IN ('done', 'cancelled'))
      ${existing ? 'AND EXISTS (SELECT 1 FROM titles WHERE id = ? AND owner_id IS ? AND updated_at = ? AND deleting_at IS NULL)' : ''} RETURNING id`)
      .bind(id, titleId, user.userId, kind, runId, JSON.stringify(files), JSON.stringify(subtitles), JSON.stringify(files.map(() => null)), JSON.stringify(files.map(() => null)), now, now, user.userId, titleId, ...(existing ? [titleId, existing.owner_id, existing.updated_at] : []))];
    if (fields) statements.push(DB.prepare(`INSERT INTO titles (id, name, kind, description, year, genre, rating, source_url, poster_key, owner_id, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM processing_jobs WHERE id = ? AND run_id = ?)`)
      .bind(titleId, fields.name, kind, fields.description, fields.year, fields.genre, fields.rating, fields.sourceUrl, posterKey, user.userId, now, now, id, runId));
    const results = await DB.batch(statements);
    if (!results[0].results.length) throw new RequestError('У сериала уже есть незавершённая загрузка, очередь заполнена или редактор устарел. Откройте «Загрузки» и завершите либо отмените задачу.', 409);
    committed = true;
    await recordEvent(user.userId, 'upload', titleId, existing?.name ?? fields!.name);
    return NextResponse.json({ job: ownedJob(await getJob(id, user.userId, user.isAdmin)) });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('processing creation failed', error);
    return NextResponse.json({ error: 'Не удалось создать загрузку. Повторите попытку.' }, { status: 500 });
  } finally {
    if (!committed && keys.length) { const { FILES } = await ensureSchema(); await FILES.delete(keys).catch(() => undefined); }
  }
}
