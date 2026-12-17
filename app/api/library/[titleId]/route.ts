import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { ensureSchema, readCatalog } from '@/lib/server';
import { readJsonBody, readLimitedForm, RequestError } from '@/lib/request-security';
import { editedEpisodes, titleFields } from '@/lib/title-metadata';
import { validatePoster } from '@/lib/poster-files';
import { validUploadId } from '@/lib/uploads';
import { takeRateLimit } from '@/lib/rate-limits';
import { deleteTitle } from '@/lib/delete-title';
import { canManageTitle } from '@/lib/admin-access';
import { recordEvent } from '@/lib/activity';

export const runtime = 'edge';
type Context = { params: Promise<{ titleId: string }> };

export async function GET(_request: Request, context: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  const { titleId } = await context.params;
  if (!validUploadId(titleId)) return NextResponse.json({ error: 'Релиз не найден.' }, { status: 404 });
  const title = (await readCatalog(titleId, user.userId))[0];
  if (title && !title.canEdit) return NextResponse.json({ error: 'Редактировать релиз может только тот, кто его загрузил.' }, { status: 403 });
  return title ? NextResponse.json({ title }) : NextResponse.json({ error: 'Релиз не найден.' }, { status: 404 });
}

export async function PATCH(request: Request, context: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  let newKey: string | null = null;
  let committed = false;
  try {
    const { titleId } = await context.params;
    if (!validUploadId(titleId)) throw new RequestError('Релиз не найден.', 404);
    const { DB, FILES } = await ensureSchema();
    const title = await DB.prepare('SELECT poster_key, updated_at, owner_id FROM titles WHERE id = ? AND deleting_at IS NULL').bind(titleId).first<{ poster_key: string | null; updated_at: number; owner_id: string | null }>();
    if (!title) throw new RequestError('Релиз не найден.', 404);
    if (!canManageTitle(user, title.owner_id)) throw new RequestError('Редактировать релиз может только загрузивший его пользователь или администратор.', 403);
    const form = await readLimitedForm(request);
    const fields = titleFields(form);
    const version = Number(form.get('updatedAt'));
    if (!Number.isSafeInteger(version) || version !== title.updated_at) throw new RequestError('Этот релиз уже изменили. Обновите редактор, чтобы не затереть изменения.', 409);
    const media = await DB.prepare('SELECT id FROM media WHERE title_id = ?').bind(titleId).all<{ id: string }>();
    const episodes = editedEpisodes(form.get('episodes'), media.results.map((item) => item.id), fields.kind);
    const posterEntry = form.get('poster');
    const poster = posterEntry instanceof File && posterEntry.size ? posterEntry : null;
    const removePoster = form.get('removePoster') === 'true';
    if (poster && removePoster) throw new RequestError('Выберите новую обложку или удаление старой.', 400);
    let posterKey = removePoster ? null : title.poster_key;
    if (poster) {
      const type = await validatePoster(poster);
      newKey = `posters/${titleId}/${crypto.randomUUID()}`;
      await FILES.put(newKey, poster.stream(), { httpMetadata: { contentType: type } });
      posterKey = newKey;
    }
    const updatedAt = Math.max(Date.now(), version + 1);
    // D1 batch is transactional. Every episode tests the OLD title version;
    // updating the title LAST prevents partial edits and stale-write races.
    const statements = episodes.map((episode) => DB.prepare(`UPDATE media SET season_number = ?, episode_number = ?, episode_title = ? WHERE id = ? AND title_id = ? AND EXISTS (SELECT 1 FROM titles WHERE id = ? AND updated_at = ? AND owner_id IS ? AND deleting_at IS NULL)`)
      .bind(episode.seasonNumber, episode.episodeNumber, episode.episodeTitle, episode.id, titleId, titleId, version, title.owner_id));
    statements.push(DB.prepare(`UPDATE titles SET name = ?, kind = ?, description = ?, year = ?, genre = ?, rating = ?, source_url = ?, poster_key = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND owner_id IS ? AND deleting_at IS NULL RETURNING id`)
      .bind(fields.name, fields.kind, fields.description, fields.year, fields.genre, fields.rating, fields.sourceUrl, posterKey, updatedAt, titleId, version, title.owner_id));
    const results = await DB.batch(statements);
    if (!results.at(-1)?.results.length) throw new RequestError('Релиз изменился во время сохранения. Обновите редактор.', 409);
    committed = true;
    await recordEvent(user.userId, 'edit', titleId, fields.name);
    // Keep earlier covers in storage for recovery; never delete a user's video.
    return NextResponse.json({ ok: true, updatedAt, posterUrl: posterKey ? `/api/posters/${titleId}?v=${updatedAt}` : null });
  } catch (error) {
    if (newKey && !committed) { const { FILES } = await ensureSchema(); await FILES.delete(newKey).catch(() => undefined); }
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('title edit failed', error);
    return NextResponse.json({ error: 'Не удалось сохранить изменения. Попробуйте ещё раз.' }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  try {
    const { titleId } = await context.params;
    if (!validUploadId(titleId)) throw new RequestError('Релиз не найден.', 404);
    const body = await readJsonBody(request);
    if (typeof body.updatedAt !== 'number' || !Number.isSafeInteger(body.updatedAt) || typeof body.confirmedName !== 'string' || body.confirmedName.length > 300) throw new RequestError('Подтвердите удаление в профиле.', 400);
    const retryAfter = await takeRateLimit('delete-title', user.userId, user.isAdmin ? 150 : 30);
    if (retryAfter) return NextResponse.json({ error: 'Слишком много попыток. Попробуйте позже.' }, { status: 429, headers: { 'Retry-After': String(retryAfter) } });
    const deleted = await deleteTitle(titleId, user.userId, body.updatedAt, body.confirmedName, user.isAdmin);
    if (deleted) await recordEvent(user.userId, 'delete', titleId, body.confirmedName);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('title deletion failed', error);
    return NextResponse.json({ error: 'Удаление не завершилось. Повторите его в профиле, чтобы освободить оставшееся место.' }, { status: 503 });
  }
}
