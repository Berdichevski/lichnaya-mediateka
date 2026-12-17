import { env } from 'cloudflare:workers';
import { schemaSql } from '@/db/schema';
import type { CatalogTitle, QualityVariant } from './catalog-types';
import type { ProgressMap } from './title-navigation';
import { visibleJobState, type ProcessingStatus, type JobState } from './processing';
import { isAdminIdentity } from './admin-access';

export type CatalogRow = CatalogTitle;

export function getEnv() {
  if (!env.DB || !env.FILES) {
    throw new Error('Sites storage bindings are not available in this environment.');
  }
  return env;
}

let schemaReady: Promise<ReturnType<typeof getEnv>> | null = null;

export function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const runtime = getEnv();
      await runtime.DB.batch([
        runtime.DB.prepare(schemaSql.titles),
        runtime.DB.prepare(schemaSql.media),
        runtime.DB.prepare(schemaSql.mediaVariants),
        runtime.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_media_variants_media_height ON media_variants (media_id, height)'),
        runtime.DB.prepare(schemaSql.subtitles),
        runtime.DB.prepare(schemaSql.progress),
        runtime.DB.prepare(schemaSql.users),
        runtime.DB.prepare(schemaSql.sessions),
        runtime.DB.prepare(schemaSql.userActivity),
        runtime.DB.prepare(schemaSql.dailyActivity),
        runtime.DB.prepare(schemaSql.activityEvents),
        runtime.DB.prepare('CREATE INDEX IF NOT EXISTS idx_user_activity_seen ON user_activity (last_seen_at)'),
        runtime.DB.prepare('CREATE INDEX IF NOT EXISTS idx_activity_events_created ON activity_events (created_at)'),
        runtime.DB.prepare('CREATE INDEX IF NOT EXISTS idx_activity_events_user_created ON activity_events (user_id, created_at)'),
        runtime.DB.prepare(schemaSql.uploads),
        runtime.DB.prepare(schemaSql.processingJobs),
        runtime.DB.prepare('CREATE INDEX IF NOT EXISTS idx_processing_jobs_user_updated ON processing_jobs (user_id, updated_at)'),
        runtime.DB.prepare('CREATE INDEX IF NOT EXISTS idx_processing_jobs_title ON processing_jobs (title_id)'),
        runtime.DB.prepare(schemaSql.registrationAttempts),
        runtime.DB.prepare(schemaSql.requestLimits),
        runtime.DB.prepare('CREATE INDEX IF NOT EXISTS idx_request_limits_expires ON request_limits (expires_at)'),
        runtime.DB.prepare('CREATE INDEX IF NOT EXISTS idx_registration_attempts_expires ON registration_attempts (expires_at)'),
        runtime.DB.prepare('CREATE INDEX IF NOT EXISTS idx_uploads_user_updated ON uploads (user_id, updated_at)'),
      ]);
      const titleColumns = await runtime.DB.prepare('PRAGMA table_info(titles)').all();
      const existingColumns = new Set((titleColumns.results as Array<Record<string, unknown>>).map((row) => String(row.name)));
      if (!existingColumns.has('rating')) await runtime.DB.prepare('ALTER TABLE titles ADD COLUMN rating REAL').run();
      if (!existingColumns.has('source_url')) await runtime.DB.prepare('ALTER TABLE titles ADD COLUMN source_url TEXT').run();
      if (!existingColumns.has('owner_id')) await runtime.DB.prepare('ALTER TABLE titles ADD COLUMN owner_id TEXT').run();
      if (!existingColumns.has('deleting_at')) await runtime.DB.prepare('ALTER TABLE titles ADD COLUMN deleting_at INTEGER').run();
      const mediaColumns = await runtime.DB.prepare('PRAGMA table_info(media)').all();
      const existingMediaColumns = new Set((mediaColumns.results as Array<Record<string, unknown>>).map((row) => String(row.name)));
      if (!existingMediaColumns.has('external_url')) await runtime.DB.prepare('ALTER TABLE media ADD COLUMN external_url TEXT').run();
      if (!existingMediaColumns.has('stream_manifest')) await runtime.DB.prepare('ALTER TABLE media ADD COLUMN stream_manifest TEXT').run();
      const jobColumns = await runtime.DB.prepare('PRAGMA table_info(processing_jobs)').all();
      const existingJobColumns = new Set((jobColumns.results as Array<Record<string, unknown>>).map((row) => String(row.name)));
      if (!existingJobColumns.has('stream_manifests_json')) await runtime.DB.prepare("ALTER TABLE processing_jobs ADD COLUMN stream_manifests_json TEXT NOT NULL DEFAULT '[]'").run();
      // Recover legacy ownership only from actual published uploads, never from
      // the current viewer, a guessed first account, or a client-supplied id.
      await runtime.DB.prepare(`UPDATE titles SET owner_id = (
        SELECT MIN(u.user_id) FROM uploads u JOIN media m ON m.id = u.id
        WHERE m.title_id = titles.id AND u.state = 'used'
        HAVING COUNT(DISTINCT u.user_id) = 1 AND COUNT(*) = (SELECT COUNT(*) FROM media WHERE title_id = titles.id)
      ) WHERE owner_id IS NULL AND EXISTS (
        SELECT 1 FROM uploads u JOIN media m ON m.id = u.id WHERE m.title_id = titles.id AND u.state = 'used'
      )`).run();
      return runtime;
    })();
  }
  return schemaReady.catch((error) => {
    schemaReady = null;
    throw error;
  });
}

export function sanitizeFileName(name: string) {
  const base = name.trim().replace(/[^a-zA-Z0-9а-яА-ЯёЁ._-]+/g, '-');
  return base.replace(/-+/g, '-').replace(/^-|-$/g, '') || 'file';
}

export function parseEpisodeTitles(value: string | null, count: number) {
  const names = (value ?? '').split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
  return Array.from({ length: count }, (_, index) => names[index] ?? `Серия ${index + 1}`);
}

export function srtToVtt(value: string) {
  const normalized = value.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const body = normalized.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return body.trimStart().startsWith('WEBVTT') ? body : `WEBVTT\n\n${body}`;
}

export async function readCatalog(titleId?: string, viewerId?: string): Promise<CatalogRow[]> {
  const runtime = await ensureSchema();
  const viewer = viewerId && viewerId === runtime.RENFLIX_ADMIN_USER_ID
    ? await runtime.DB.prepare('SELECT email FROM users WHERE id = ?').bind(viewerId).first<{ email: string }>() : null;
  const admin = isAdminIdentity(viewer && viewerId ? { userId: viewerId, email: viewer.email } : null, runtime.RENFLIX_ADMIN_USER_ID, runtime.RENFLIX_ADMIN_EMAIL);
  const result = await runtime.DB.prepare(`
    SELECT
      t.id, t.name, t.kind, t.description, t.year, t.genre, t.rating, t.source_url, t.poster_key,
      t.created_at, t.updated_at, t.owner_id, m.id AS media_id, m.season_number, m.episode_number,
      m.episode_title, m.file_name, m.content_type, m.size_bytes, m.source_width, m.source_height
    FROM titles t
    LEFT JOIN media m ON m.title_id = t.id
    WHERE t.deleting_at IS NULL ${titleId ? 'AND t.id = ?' : ''}
    ORDER BY t.created_at DESC, m.season_number ASC, m.episode_number ASC
  `).bind(...(titleId ? [titleId] : [])).all();

  const subtitleResult = await runtime.DB.prepare(`
    SELECT id, media_id, label, language FROM subtitles ORDER BY created_at ASC
  `).all();
  const subtitleMap = new Map<string, Array<{ id: string; label: string; language: string }>>();
  for (const row of subtitleResult.results as Array<Record<string, unknown>>) {
    const list = subtitleMap.get(String(row.media_id)) ?? [];
    list.push({ id: String(row.id), label: String(row.label), language: String(row.language) });
    subtitleMap.set(String(row.media_id), list);
  }

  const records = new Map<string, CatalogRow>();
  const jobs = await runtime.DB.prepare(`SELECT id, title_id, state, percent, file_index, json_array_length(files_json) AS file_count, detail, updated_at FROM processing_jobs WHERE state != 'done' ${titleId ? 'AND title_id = ?' : ''} ORDER BY created_at DESC`).bind(...(titleId ? [titleId] : [])).all<Record<string, unknown>>();
  const processing = new Map<string, ProcessingStatus[]>();
  for (const row of jobs.results) {
    const list = processing.get(String(row.title_id)) ?? [];
    // Keep only the latest cancelled task, and only when there is no live task.
    if (list.length && row.state === 'cancelled') continue;
    list.push({ id: String(row.id), titleId: String(row.title_id), state: visibleJobState(String(row.state) as JobState, Number(row.updated_at)), percent: row.percent == null ? null : Number(row.percent), fileIndex: Number(row.file_index), fileCount: Number(row.file_count), detail: String(row.detail), updatedAt: Number(row.updated_at) });
    processing.set(String(row.title_id), list);
  }
  const variants = await runtime.DB.prepare(`SELECT v.* FROM media_variants v ${titleId ? 'JOIN media m ON m.id = v.media_id WHERE m.title_id = ?' : ''} ORDER BY v.height DESC`).bind(...(titleId ? [titleId] : [])).all<Record<string, unknown>>();
  for (const row of result.results as Array<Record<string, unknown>>) {
    const titleId = String(row.id);
    const current = records.get(titleId) ?? {
      id: titleId,
      name: String(row.name),
      kind: String(row.kind) as 'film' | 'series',
      description: row.description ? String(row.description) : null,
      year: row.year == null ? null : Number(row.year),
      genre: row.genre ? String(row.genre) : null,
      rating: row.rating == null ? null : Number(row.rating),
      sourceUrl: row.source_url ? String(row.source_url) : null,
      posterKey: row.poster_key ? String(row.poster_key) : null,
      posterUrl: row.poster_key ? `/api/posters/${titleId}?v=${row.updated_at}` : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      canEdit: admin || Boolean(viewerId && row.owner_id === viewerId),
      processing: processing.get(titleId) ?? [],
      media: [],
    };
    if (row.media_id) {
      const mediaId = String(row.media_id);
      current.media.push({
        id: mediaId,
        seasonNumber: row.season_number == null ? null : Number(row.season_number),
        episodeNumber: row.episode_number == null ? null : Number(row.episode_number),
        episodeTitle: row.episode_title ? String(row.episode_title) : null,
        fileName: String(row.file_name),
        contentType: String(row.content_type),
        sizeBytes: Number(row.size_bytes),
        sourceWidth: row.source_width == null ? null : Number(row.source_width),
        sourceHeight: row.source_height == null ? null : Number(row.source_height),
        subtitles: subtitleMap.get(mediaId) ?? [],
        qualities: variants.results.filter((variant) => variant.media_id === mediaId).map(qualityRow),
      });
    }
    records.set(titleId, current);
  }
  return Array.from(records.values());
}

function qualityRow(row: Record<string, unknown>): QualityVariant {
  return { id: String(row.id), width: Number(row.width), height: Number(row.height), durationSeconds: Number(row.duration_seconds), fileName: String(row.file_name), contentType: String(row.content_type), sizeBytes: Number(row.size_bytes), adaptive: Boolean(row.stream_manifest) };
}

export async function readQualities(mediaId: string) {
  const { DB } = await ensureSchema();
  const result = await DB.prepare('SELECT * FROM media_variants WHERE media_id = ? ORDER BY height DESC').bind(mediaId).all<Record<string, unknown>>();
  return result.results.map(qualityRow);
}

export async function readQuality(mediaId: string, qualityId: string) {
  const { DB } = await ensureSchema();
  return DB.prepare('SELECT * FROM media_variants WHERE media_id = ? AND id = ?').bind(mediaId, qualityId).first<Record<string, unknown>>();
}

export async function readQualityPackages(mediaId: string) {
  const { DB } = await ensureSchema();
  const result = await DB.prepare('SELECT id, height, width, duration_seconds, file_key, size_bytes, stream_manifest FROM media_variants WHERE media_id = ? AND stream_manifest IS NOT NULL ORDER BY height ASC').bind(mediaId).all<Record<string, unknown>>();
  return result.results;
}

export async function readMedia(mediaId: string) {
  const runtime = await ensureSchema();
  return runtime.DB.prepare(`
    SELECT m.*, t.name AS title_name, t.kind AS title_kind, t.description AS title_description,
      t.year AS title_year, t.genre AS title_genre, t.poster_key AS poster_key, t.updated_at AS title_updated_at, t.owner_id AS owner_id
    FROM media m JOIN titles t ON t.id = m.title_id WHERE m.id = ?1 AND t.deleting_at IS NULL
  `).bind(mediaId).first<Record<string, unknown>>();
}

export async function readNextEpisode(mediaId: string) {
  const { DB } = await ensureSchema();
  return DB.prepare(`
    WITH current_episode AS (
      SELECT m.id, m.title_id, m.season_number, m.episode_number, m.created_at
      FROM media m JOIN titles t ON t.id = m.title_id
      WHERE m.id = ?1 AND t.kind = 'series' AND t.deleting_at IS NULL
    )
    SELECT next.id, next.season_number, next.episode_number, next.episode_title
    FROM current_episode current
    JOIN media next ON next.title_id = current.title_id AND next.id != current.id
    WHERE
      COALESCE(next.season_number, 1) > COALESCE(current.season_number, 1)
      OR (COALESCE(next.season_number, 1) = COALESCE(current.season_number, 1)
        AND COALESCE(next.episode_number, 1) > COALESCE(current.episode_number, 1))
      OR (COALESCE(next.season_number, 1) = COALESCE(current.season_number, 1)
        AND COALESCE(next.episode_number, 1) = COALESCE(current.episode_number, 1)
        AND (next.created_at > current.created_at OR (next.created_at = current.created_at AND next.id > current.id)))
    ORDER BY COALESCE(next.season_number, 1), COALESCE(next.episode_number, 1), next.created_at, next.id
    LIMIT 1
  `).bind(mediaId).first<Record<string, unknown>>();
}

export async function readSubtitles(mediaId: string) {
  const runtime = await ensureSchema();
  const result = await runtime.DB.prepare('SELECT id, label, language FROM subtitles WHERE media_id = ?1 ORDER BY created_at ASC').bind(mediaId).all();
  return (result.results as Array<Record<string, unknown>>).map((row) => ({
    id: String(row.id),
    label: String(row.label),
    language: String(row.language),
  }));
}

export async function readProgress(userId: string, titleId?: string): Promise<ProgressMap> {
  const { DB } = await ensureSchema();
  const rows = await DB.prepare(`SELECT p.media_id, p.position_seconds, p.duration_seconds, p.updated_at
    FROM progress p ${titleId ? 'JOIN media m ON m.id = p.media_id' : ''}
    WHERE p.user_id = ? ${titleId ? 'AND m.title_id = ?' : ''}`)
    .bind(userId, ...(titleId ? [titleId] : [])).all<Record<string, unknown>>();
  return Object.fromEntries(rows.results.map((row) => [String(row.media_id), {
    positionSeconds: Number(row.position_seconds), durationSeconds: Number(row.duration_seconds), updatedAt: Number(row.updated_at),
  }]));
}
