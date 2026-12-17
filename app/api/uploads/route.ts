import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { ensureSchema, sanitizeFileName } from '@/lib/server';
import { cleanExpiredUploads } from '@/lib/uploads';
import { UNATTACHED_UPLOAD_COUNT_SQL } from '@/lib/upload-retention';
import { MAX_VIDEO_BYTES, UPLOAD_CHUNK_BYTES, videoContentType } from '@/lib/video-formats';
import { readJsonBody, RequestError } from '@/lib/request-security';
import { takeRateLimit } from '@/lib/rate-limits';

export const runtime = 'edge';

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix, чтобы загрузить видео.' }, { status: 401 });
  try {
    const input = await readJsonBody(request);
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const size = input.size;
    const contentType = videoContentType(name);
    if (!name || name.length > 255 || contentType !== 'video/mp4') return NextResponse.json({ error: 'Перед загрузкой видео должно пройти проверку и преобразование в MP4 H.264/AAC через студию.' }, { status: 400 });
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > MAX_VIDEO_BYTES) return NextResponse.json({ error: 'Недопустимый размер файла. Максимум — 20 ГБ.' }, { status: 400 });
    const retryAfter = await takeRateLimit('upload-init', user.userId, 120);
    if (retryAfter) return NextResponse.json({ error: 'Слишком много новых загрузок. Попробуйте позже.' }, { status: 429, headers: { 'Retry-After': String(retryAfter) } });
    const { DB, FILES } = await ensureSchema();
    await cleanExpiredUploads(user.userId);
    const id = crypto.randomUUID();
    const key = `media/uploads/${user.userId}/${id}-${sanitizeFileName(name)}`;
    const upload = await FILES.createMultipartUpload(key, { httpMetadata: { contentType } });
    try {
      // Admission is atomic even when several tabs initialize files concurrently.
      const inserted = await DB.prepare(`INSERT INTO uploads (id, user_id, file_key, file_name, content_type, size_bytes, multipart_id, created_at, updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8 WHERE ${UNATTACHED_UPLOAD_COUNT_SQL} < 60`)
        .bind(id, user.userId, key, name, contentType, size, upload.uploadId, Date.now()).run();
      if (inserted.meta.changes !== 1) {
        await upload.abort();
        return NextResponse.json({ error: 'Не более 60 незавершённых загрузок. Добавьте уже загруженные видео в каталог или отмените их.' }, { status: 409 });
      }
    } catch (error) {
      await upload.abort().catch(() => undefined);
      throw error;
    }
    return NextResponse.json({ id, chunkSize: UPLOAD_CHUNK_BYTES });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('upload initialization failed', error);
    return NextResponse.json({ error: 'Не удалось начать загрузку. Попробуйте ещё раз.' }, { status: 500 });
  }
}
