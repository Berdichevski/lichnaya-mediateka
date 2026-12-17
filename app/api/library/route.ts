import { getCurrentUser } from '@/app/own-auth';
import { NextResponse } from 'next/server';
import { ensureSchema, parseEpisodeTitles, sanitizeFileName, srtToVtt } from '@/lib/server';
import { MAX_RELEASE_FILES } from '@/lib/video-formats';
import { validUploadId, type UploadRow } from '@/lib/uploads';
import { readLimitedForm, RequestError } from '@/lib/request-security';
import { releaseEpisodeNames, titleFields } from '@/lib/title-metadata';
import { validatePoster } from '@/lib/poster-files';
import { recordEvent } from '@/lib/activity';

export const runtime = 'edge';

function isUpload(file: FormDataEntryValue): file is File {
  return file instanceof File && file.size > 0 && Boolean(file.name);
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Для загрузки войдите в аккаунт RenFlix.' }, { status: 401 });
  // Videos travel through /api/uploads in bounded chunks, never formData().
  if (Number(request.headers.get('content-length')) > 16 * 1024 ** 2) return NextResponse.json({ error: 'Обложка и субтитры вместе не должны превышать 16 МБ. Видео загружается отдельно.' }, { status: 413 });
  const titleId = crypto.randomUUID();
  const newKeys: string[] = [];
  let claimed = false;
  try {
    const form = await readLimitedForm(request);
    const { name, kind, description, year, genre, rating, sourceUrl } = titleFields(form);
    const season = Number(form.get('season'));
    const seasonNumber = kind === 'series' && Number.isFinite(season) && season > 0 ? Math.round(season) : null;
    const uploadIds = form.getAll('videoUploadIds').map(String);
    const subtitles = form.getAll('subtitles').filter(isUpload);
    const posterEntry = form.get('poster');
    const poster = posterEntry && isUpload(posterEntry) ? posterEntry : null;

    if (!name || name.length > 300 || !uploadIds.length || uploadIds.length > MAX_RELEASE_FILES || new Set(uploadIds).size !== uploadIds.length || !uploadIds.every(validUploadId)) {
      return NextResponse.json({ error: 'Укажите название и загрузите видео через студию. Если страница давно открыта — обновите её.' }, { status: 400 });
    }
    const posterType = poster ? await validatePoster(poster) : null;
    if ((description?.length ?? 0) > 10000 || (genre?.length ?? 0) > 300 || (sourceUrl?.length ?? 0) > 2048 || String(form.get('episodeTitles') ?? '').length > 15000) return NextResponse.json({ error: 'Слишком длинное описание или название серии.' }, { status: 400 });
    if (subtitles.length > MAX_RELEASE_FILES || subtitles.some((file) => file.size > 2 * 1024 ** 2 || !/\.(vtt|srt)$/i.test(file.name)) || subtitles.reduce((total, file) => total + file.size, 0) > 6 * 1024 ** 2) return NextResponse.json({ error: 'Допустимы субтитры SRT/VTT: до 2 МБ на файл и до 6 МБ всего.' }, { status: 400 });
    // The structured list preserves commas and empty slots. Keep the legacy
    // field for clients opened before this deployment.
    const episodeTitles = form.has('episodeTitleList') ? releaseEpisodeNames(form.get('episodeTitleList')!, uploadIds.length) : parseEpisodeTitles(String(form.get('episodeTitles') ?? ''), uploadIds.length);

    const storage = await ensureSchema();
    // Claim all files before publishing. Cancels and concurrent submissions can
    // no longer delete or publish any claimed file while the DB batch commits.
    const claim = await storage.DB.prepare("UPDATE uploads SET state = 'finalizing', release_id = ?, updated_at = ? WHERE user_id = ? AND state = 'ready' AND id IN (SELECT value FROM json_each(?)) RETURNING *")
      .bind(titleId, Date.now(), user.userId, JSON.stringify(uploadIds)).all<UploadRow>();
    claimed = true;
    if (claim.results.length !== uploadIds.length) {
      await storage.DB.prepare("UPDATE uploads SET state = 'ready', release_id = NULL WHERE release_id = ?1 AND state = 'finalizing'").bind(titleId).run();
      claimed = false;
      return NextResponse.json({ error: 'Некоторые видео ещё не загружены или уже добавлены в каталог. Повторите загрузку.' }, { status: 409 });
    }
    const uploads = uploadIds.map((id) => claim.results.find((row) => row.id === id)!);
    const now = Date.now();
    let posterKey: string | null = null;
    if (poster) {
      posterKey = `posters/${titleId}/${sanitizeFileName(poster.name)}`;
      newKeys.push(posterKey);
      await storage.FILES.put(posterKey, poster.stream(), { httpMetadata: { contentType: posterType! } });
    }
    const mediaRows = uploads.map((video, index) => ({ id: video.id, seasonNumber, episodeNumber: kind === 'series' ? index + 1 : null, episodeTitle: kind === 'series' ? episodeTitles[index] : null, fileKey: video.file_key, fileName: video.file_name, contentType: video.content_type, sizeBytes: video.size_bytes }));
    const subtitleRows: Array<{ id: string; mediaId: string; label: string; language: string; fileKey: string }> = [];
    for (const [index, subtitle] of subtitles.entries()) {
      const media = uploads[index] ?? uploads[0];
      const subtitleId = crypto.randomUUID();
      const key = `subtitles/${media.id}/${subtitleId}.vtt`;
      newKeys.push(key);
      await storage.FILES.put(key, srtToVtt(await subtitle.text()), { httpMetadata: { contentType: 'text/vtt; charset=utf-8' } });
      const language = (subtitle.name.match(/\.([a-z]{2,3})(?:\.|$)/i)?.[1] ?? 'ru').toLowerCase();
      subtitleRows.push({ id: subtitleId, mediaId: media.id, label: subtitle.name.replace(/\.(vtt|srt)$/i, ''), language, fileKey: key });
    }
    const statements = [storage.DB.prepare(`INSERT INTO titles (id, name, kind, description, year, genre, rating, source_url, poster_key, created_at, updated_at, owner_id)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?11)`)
      .bind(titleId, name, kind, description, year, genre, rating, sourceUrl, posterKey, now, user.userId),
    storage.DB.prepare(`INSERT INTO media (id, title_id, season_number, episode_number, episode_title, file_key, file_name, content_type, size_bytes, created_at)
      SELECT json_extract(item.value, '$.id'), ?, json_extract(item.value, '$.seasonNumber'), json_extract(item.value, '$.episodeNumber'), json_extract(item.value, '$.episodeTitle'), json_extract(item.value, '$.fileKey'), json_extract(item.value, '$.fileName'), json_extract(item.value, '$.contentType'), json_extract(item.value, '$.sizeBytes'), ? FROM json_each(?) AS item`)
      .bind(titleId, now, JSON.stringify(mediaRows))];
    if (subtitleRows.length) statements.push(storage.DB.prepare(`INSERT INTO subtitles (id, media_id, label, language, file_key, created_at)
      SELECT json_extract(item.value, '$.id'), json_extract(item.value, '$.mediaId'), json_extract(item.value, '$.label'), json_extract(item.value, '$.language'), json_extract(item.value, '$.fileKey'), ? FROM json_each(?) AS item`)
      .bind(now, JSON.stringify(subtitleRows)));
    statements.push(storage.DB.prepare("UPDATE uploads SET state = 'used', updated_at = ?1 WHERE release_id = ?2 AND state = 'finalizing'").bind(now, titleId));
    await storage.DB.batch(statements);
    claimed = false;
    await recordEvent(user.userId, 'upload', titleId, name);
    return NextResponse.json({ ok: true, titleId, media: uploads.map((file) => ({ id: file.id, fileName: file.file_name })) });
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('library upload failed', error);
    if (claimed) {
      const storage = await ensureSchema();
      await storage.DB.prepare("UPDATE uploads SET state = 'ready', release_id = NULL WHERE release_id = ?1 AND state = 'finalizing'").bind(titleId).run().catch(() => undefined);
      if (newKeys.length) await storage.FILES.delete(newKeys).catch(() => undefined);
    }
    return NextResponse.json({ error: 'Не удалось сохранить релиз. Попробуйте ещё раз.' }, { status: 500 });
  }
}
