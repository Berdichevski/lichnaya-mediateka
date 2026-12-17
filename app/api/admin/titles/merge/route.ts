import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { recordEvent } from '@/lib/activity';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { ensureSchema } from '@/lib/server';
import { validUploadId } from '@/lib/uploads';

export const runtime = 'edge';
const headers = { 'Cache-Control': 'private, no-store' };
type MergeTitle = { id: string; name: string; kind: string; owner_id: string | null; updated_at: number };

const normalizedName = (value: string) => value.trim().toLocaleLowerCase('ru-RU').replace(/\s+/g, ' ');

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401, headers });
  if (!user.isAdmin) return NextResponse.json({ error: 'Нет доступа.' }, { status: 403, headers });
  try {
    const body = await readJsonBody(request);
    const sourceId = typeof body.sourceId === 'string' ? body.sourceId : '';
    const targetId = typeof body.targetId === 'string' ? body.targetId : '';
    if (!validUploadId(sourceId) || !validUploadId(targetId) || sourceId === targetId || body.confirm !== true) {
      throw new RequestError('Выберите две разные карточки и подтвердите объединение.', 400);
    }
    const { DB } = await ensureSchema();
    const [source, target] = await Promise.all([
      DB.prepare('SELECT id, name, kind, owner_id, updated_at FROM titles WHERE id = ? AND deleting_at IS NULL').bind(sourceId).first<MergeTitle>(),
      DB.prepare('SELECT id, name, kind, owner_id, updated_at FROM titles WHERE id = ? AND deleting_at IS NULL').bind(targetId).first<MergeTitle>(),
    ]);
    if (!source || !target) throw new RequestError('Одна из карточек не найдена.', 404);
    if (source.kind !== 'series' || target.kind !== 'series') throw new RequestError('Объединять можно только сериалы.', 400);
    if (normalizedName(source.name) !== normalizedName(target.name)) throw new RequestError('Названия сериалов не совпадают.', 409);
    if (source.owner_id !== target.owner_id) throw new RequestError('У карточек разные владельцы.', 409);
    const [active, collision, sourceCount, targetCount] = await Promise.all([
      DB.prepare("SELECT id FROM processing_jobs WHERE title_id IN (?, ?) AND state NOT IN ('done', 'cancelled') LIMIT 1").bind(sourceId, targetId).first(),
      DB.prepare(`SELECT s.id FROM media s JOIN media t ON t.title_id = ?2
        AND t.season_number IS s.season_number AND t.episode_number IS s.episode_number
        WHERE s.title_id = ?1 LIMIT 1`).bind(sourceId, targetId).first(),
      DB.prepare('SELECT COUNT(*) AS count FROM media WHERE title_id = ?').bind(sourceId).first<{ count: number }>(),
      DB.prepare('SELECT COUNT(*) AS count FROM media WHERE title_id = ?').bind(targetId).first<{ count: number }>(),
    ]);
    if (active) throw new RequestError('Сначала завершите или отмените обработку этих сериалов.', 409);
    if (collision) throw new RequestError('В карточках есть серии с одинаковыми номерами. Сначала устраните дубликаты.', 409);
    const now = Math.max(Date.now(), target.updated_at + 1);
    const result = await DB.batch([
      DB.prepare('UPDATE media SET title_id = ? WHERE title_id = ?').bind(targetId, sourceId),
      DB.prepare('UPDATE processing_jobs SET title_id = ? WHERE title_id = ?').bind(targetId, sourceId),
      DB.prepare('UPDATE uploads SET release_id = ? WHERE release_id = ?').bind(targetId, sourceId),
      DB.prepare('UPDATE activity_events SET title_id = ?, title_name = ? WHERE title_id = ?').bind(targetId, target.name, sourceId),
      DB.prepare('UPDATE titles SET updated_at = ? WHERE id = ? AND updated_at = ? RETURNING id').bind(now, targetId, target.updated_at),
      DB.prepare(`DELETE FROM titles WHERE id = ? AND updated_at = ?
        AND NOT EXISTS (SELECT 1 FROM media WHERE title_id = ?)
        AND NOT EXISTS (SELECT 1 FROM processing_jobs WHERE title_id = ?) RETURNING id`).bind(sourceId, source.updated_at, sourceId, sourceId),
    ]);
    if (!result[4].results.length || !result[5].results.length) throw new RequestError('Карточки изменились во время объединения. Обновите админку и повторите.', 409);
    await recordEvent(user.userId, 'edit', targetId, target.name);
    return NextResponse.json({ ok: true, targetId, moved: Number(sourceCount?.count ?? 0), total: Number(sourceCount?.count ?? 0) + Number(targetCount?.count ?? 0) }, { headers });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    console.error('title merge failed', error);
    return NextResponse.json({ error: 'Не удалось объединить сериалы.' }, { status: 503, headers });
  }
}
