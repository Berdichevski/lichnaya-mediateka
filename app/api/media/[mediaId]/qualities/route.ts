import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { ensureSchema, readQualities } from '@/lib/server';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { qualityDimensions } from '@/lib/video-quality';
import { readUpload, validUploadId, type UploadRow } from '@/lib/uploads';
import { canManageTitle } from '@/lib/admin-access';
import { parseStreamPackage } from '@/lib/media-package';

export const runtime = 'edge';

export async function POST(request: Request, context: { params: Promise<{ mediaId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  const claimId = crypto.randomUUID();
  let claimed = false;
  try {
    const { mediaId } = await context.params;
    const body = await readJsonBody(request);
    if (!validUploadId(mediaId) || typeof body.uploadId !== 'string' || !validUploadId(body.uploadId)) throw new RequestError('Некорректный файл.', 400);
    const dimensions = qualityDimensions(body);
    const { DB } = await ensureSchema();
    const title = await DB.prepare('SELECT t.id, t.owner_id, t.updated_at FROM media m JOIN titles t ON t.id = m.title_id WHERE m.id = ? AND t.deleting_at IS NULL').bind(mediaId).first<{ id: string; owner_id: string | null; updated_at: number }>();
    if (!title) throw new RequestError('Видео не найдено.', 404);
    if (!canManageTitle(user, title.owner_id)) throw new RequestError('Нет доступа к редактированию релиза.', 403);
    const existing = await DB.prepare('SELECT id FROM media_variants WHERE media_id = ? AND height = ?').bind(mediaId, dimensions.height).first<{ id: string }>();
    // A response lost after commit may be retried without publishing twice.
    if (existing?.id === body.uploadId) {
      const upload = await readUpload(body.uploadId, user.userId);
      if (upload?.state === 'used') return NextResponse.json({ ok: true, qualities: await readQualities(mediaId) });
    }
    if (existing) throw new RequestError(`Версия ${dimensions.height}p уже добавлена.`, 409);
    const upload = await DB.prepare("UPDATE uploads SET state = 'finalizing', release_id = ?, updated_at = ? WHERE id = ? AND user_id = ? AND state = 'ready' AND content_type = 'video/mp4' RETURNING *")
      .bind(claimId, Date.now(), body.uploadId, user.userId).first<UploadRow>();
    if (!upload) throw new RequestError('Загрузите проверенный MP4 через редактор.', 409);
    const streamPackage = body.streamPackage == null ? null : parseStreamPackage(body.streamPackage, Number(upload.size_bytes));
    claimed = true;
    const now = Date.now();
    const guard = 'EXISTS (SELECT 1 FROM media m JOIN titles t ON t.id = m.title_id WHERE m.id = ? AND t.id = ? AND t.owner_id IS ? AND t.updated_at = ? AND t.deleting_at IS NULL)';
    const guardValues = [mediaId, title.id, title.owner_id, title.updated_at];
    const results = await DB.batch([
      DB.prepare(`INSERT INTO media_variants (id, media_id, height, width, duration_seconds, file_key, file_name, content_type, stream_manifest, size_bytes, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard} RETURNING id`)
        .bind(upload.id, mediaId, dimensions.height, dimensions.width, dimensions.durationSeconds, upload.file_key, upload.file_name, upload.content_type, streamPackage ? JSON.stringify(streamPackage) : null, upload.size_bytes, now, ...guardValues),
      DB.prepare(`UPDATE uploads SET state = 'used', release_id = ?, updated_at = ? WHERE id = ? AND release_id = ? AND state = 'finalizing' AND ${guard}`).bind(title.id, now, upload.id, claimId, ...guardValues),
    ]);
    if (!results[0].results.length) throw new RequestError('Релиз изменился или удаляется. Обновите редактор.', 409);
    claimed = false;
    return NextResponse.json({ ok: true, qualities: await readQualities(mediaId) });
  } catch (error) {
    if (claimed) {
      const { DB } = await ensureSchema();
      await DB.prepare("UPDATE uploads SET state = 'ready', release_id = NULL WHERE release_id = ? AND state = 'finalizing'").bind(claimId).run().catch(() => undefined);
    }
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (String(error).includes('UNIQUE constraint failed')) return NextResponse.json({ error: 'Эта версия качества уже добавлена.' }, { status: 409 });
    console.error('quality upload failed', error);
    return NextResponse.json({ error: 'Не удалось добавить версию качества. Обновите редактор и проверьте список.' }, { status: 500 });
  }
}
