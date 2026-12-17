import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { ensureSchema } from '@/lib/server';
import { discardUpload, expectedPartSize, readUpload } from '@/lib/uploads';
import { UPLOAD_CHUNK_BYTES } from '@/lib/video-formats';
import { assertSameOrigin, readLimitedBytes, RequestError } from '@/lib/request-security';

export const runtime = 'edge';
type Context = { params: Promise<{ uploadId: string }> };

// Only the uploader can inspect a checkpoint. No storage keys or multipart
// credentials are exposed; these bytes describe server-acknowledged parts.
export async function GET(_request: Request, context: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix снова.' }, { status: 401 });
  try {
    const { uploadId } = await context.params;
    const row = await readUpload(uploadId, user.userId);
    if (!row) return NextResponse.json({ error: 'Загрузка не найдена.' }, { status: 404 });
    return NextResponse.json({ state: row.state, size: row.size_bytes, chunkSize: UPLOAD_CHUNK_BYTES, parts: JSON.parse(row.parts_json).length }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'Не удалось проверить принятые части видео.' }, { status: 503 });
  }
}

export async function PUT(request: Request, context: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Сессия закончилась. Войдите в RenFlix снова.' }, { status: 401 });
  try {
    assertSameOrigin(request);
    const { uploadId } = await context.params;
    const row = await readUpload(uploadId, user.userId);
    if (!row || row.state !== 'uploading') return NextResponse.json({ error: 'Загрузка не найдена или уже завершена.' }, { status: 404 });
    const partNumber = Number(new URL(request.url).searchParams.get('part'));
    const size = expectedPartSize(row.size_bytes, partNumber);
    if (!size || Number(request.headers.get('content-length')) !== size) return NextResponse.json({ error: 'Некорректный размер части файла.' }, { status: 400 });
    const parts = JSON.parse(row.parts_json) as R2UploadedPart[];
    if (partNumber <= parts.length) return NextResponse.json({ ok: true }); // Safe retry after a lost response.
    if (partNumber !== parts.length + 1) return NextResponse.json({ error: 'Нарушен порядок частей файла. Повторите загрузку.' }, { status: 409 });
    const bytes = await readLimitedBytes(request, size);
    if (bytes.byteLength !== size) return NextResponse.json({ error: 'Часть файла получена не полностью.' }, { status: 400 });
    const { DB, FILES } = await ensureSchema();
    const part = await FILES.resumeMultipartUpload(row.file_key, row.multipart_id).uploadPart(partNumber, bytes);
    parts.push(part);
    const updated = await DB.prepare("UPDATE uploads SET parts_json = ?1, updated_at = ?2 WHERE id = ?3 AND user_id = ?4 AND state = 'uploading' AND parts_json = ?5")
      .bind(JSON.stringify(parts), Date.now(), row.id, user.userId, row.parts_json).run();
    if (!updated.meta.changes) return NextResponse.json({ error: 'Состояние загрузки изменилось. Повторите часть.' }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('upload part failed', error);
    return NextResponse.json({ error: 'Не удалось передать часть видео. Попробуйте ещё раз.' }, { status: 503 });
  }
}

export async function POST(request: Request, context: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix снова.' }, { status: 401 });
  try {
    assertSameOrigin(request);
    const { uploadId } = await context.params;
    const row = await readUpload(uploadId, user.userId);
    if (!row) return NextResponse.json({ error: 'Загрузка не найдена.' }, { status: 404 });
    if (row.state === 'ready') return NextResponse.json({ ok: true });
    if (row.state !== 'uploading') return NextResponse.json({ error: 'Загрузка уже закрыта.' }, { status: 409 });
    const parts = JSON.parse(row.parts_json) as R2UploadedPart[];
    if (parts.length !== Math.ceil(row.size_bytes / UPLOAD_CHUNK_BYTES)) return NextResponse.json({ error: 'Получены не все части видео.' }, { status: 400 });
    const { DB, FILES } = await ensureSchema();
    // HEAD makes completion retryable if R2 completed but the DB update failed.
    let object = await FILES.head(row.file_key);
    if (!object) object = await FILES.resumeMultipartUpload(row.file_key, row.multipart_id).complete(parts);
    if (object.size !== row.size_bytes) return NextResponse.json({ error: 'Размер загруженного видео не совпал. Повторите загрузку.' }, { status: 400 });
    const result = await DB.prepare("UPDATE uploads SET state = 'ready', updated_at = ?1 WHERE id = ?2 AND state = 'uploading'").bind(Date.now(), row.id).run();
    if (!result.meta.changes) return NextResponse.json({ error: 'Загрузка была отменена.' }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('upload completion failed', error);
    return NextResponse.json({ error: 'Не удалось завершить загрузку видео.' }, { status: 503 });
  }
}

export async function DELETE(request: Request, context: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix снова.' }, { status: 401 });
  try {
    assertSameOrigin(request);
    const { uploadId } = await context.params;
    const row = await readUpload(uploadId, user.userId);
    if (!row) return NextResponse.json({ ok: true });
    if (!await discardUpload(row)) return NextResponse.json({ error: 'Файл уже сохраняется в каталоге.' }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('upload cancellation failed', error);
    return NextResponse.json({ error: 'Не удалось удалить незавершённую загрузку.' }, { status: 503 });
  }
}
