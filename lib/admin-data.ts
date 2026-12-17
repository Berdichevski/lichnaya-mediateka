import { ensureSchema } from './server';
import type { AdminOverview, AdminUserDetail } from './admin-types';

type Row = Record<string, unknown>;
const number = (value: unknown) => Number(value ?? 0);
const optionalNumber = (value: unknown) => value == null ? null : Number(value);

export async function readAdminOverview(userPage: number, eventPage: number, query: string): Promise<AdminOverview> {
  const { DB } = await ensureSchema();
  const now = Date.now();
  const days = Array.from({ length: 14 }, (_, i) => new Date(now - (13 - i) * 86400000).toISOString().slice(0, 10));
  const [summary, users, events, daily, popular, jobs] = await Promise.all([
    DB.prepare(`SELECT (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM user_activity WHERE last_seen_at > ?1) AS online,
      (SELECT COUNT(*) FROM user_activity WHERE last_seen_at > ?2) AS active24h,
      (SELECT COUNT(*) FROM titles WHERE kind = 'film' AND deleting_at IS NULL) AS films,
      (SELECT COUNT(*) FROM titles WHERE kind = 'series' AND deleting_at IS NULL) AS series,
      (SELECT COUNT(*) FROM media m JOIN titles t ON t.id = m.title_id WHERE t.deleting_at IS NULL) AS videos,
      (SELECT COUNT(*) FROM progress p JOIN media m ON m.id = p.media_id JOIN titles t ON t.id = m.title_id WHERE p.position_seconds > 0 AND t.deleting_at IS NULL) AS startedVideos`)
      .bind(now - 120_000, now - 86400000).first<Row>(),
    DB.prepare(`SELECT u.id, u.email, u.display_name, u.created_at, a.last_seen_at, a.surface,
      (SELECT MAX(created_at) FROM sessions WHERE user_id = u.id) AS last_login_at,
      (SELECT COUNT(*) FROM progress WHERE user_id = u.id AND position_seconds > 0) AS started_videos,
      (SELECT COUNT(*) FROM titles WHERE owner_id = u.id AND deleting_at IS NULL) AS title_count
      FROM users u LEFT JOIN user_activity a ON a.user_id = u.id
      WHERE u.email LIKE ?1 OR u.display_name LIKE ?1 ORDER BY COALESCE(a.last_seen_at, u.created_at) DESC, u.id LIMIT 51 OFFSET ?2`)
      .bind(`%${query}%`, userPage * 50).all<Row>(),
    DB.prepare(`SELECT e.id, e.user_id, u.email, e.kind, e.title_id, e.title_name, e.created_at
      FROM activity_events e JOIN users u ON u.id = e.user_id ORDER BY e.created_at DESC, e.id DESC LIMIT 41 OFFSET ?`).bind(eventPage * 40).all<Row>(),
    DB.prepare('SELECT day, COUNT(*) AS users FROM daily_activity WHERE day >= ? GROUP BY day ORDER BY day').bind(days[0]).all<Row>(),
    DB.prepare(`SELECT t.id, t.name, COUNT(DISTINCT p.user_id) AS viewers, COUNT(*) AS started_videos
      FROM progress p JOIN media m ON m.id = p.media_id JOIN titles t ON t.id = m.title_id
      WHERE p.position_seconds > 0 AND t.deleting_at IS NULL GROUP BY t.id, t.name ORDER BY viewers DESC, started_videos DESC LIMIT 8`).all<Row>(),
    DB.prepare(`SELECT j.id, t.name, u.email, j.state, j.percent, j.updated_at FROM processing_jobs j
      JOIN users u ON u.id = j.user_id JOIN titles t ON t.id = j.title_id
      WHERE j.state NOT IN ('done', 'cancelled') AND t.deleting_at IS NULL ORDER BY j.updated_at DESC LIMIT 50`).all<Row>(),
  ]);
  return {
    checkedAt: now,
    summary: { users: number(summary?.users), online: number(summary?.online), active24h: number(summary?.active24h), films: number(summary?.films), series: number(summary?.series), videos: number(summary?.videos), startedVideos: number(summary?.startedVideos) },
    users: users.results.slice(0, 50).map((row) => ({ id: String(row.id), email: String(row.email), displayName: String(row.display_name), createdAt: number(row.created_at), lastSeenAt: optionalNumber(row.last_seen_at), lastLoginAt: optionalNumber(row.last_login_at), surface: row.surface == null ? null : String(row.surface), startedVideos: number(row.started_videos), titleCount: number(row.title_count) })),
    usersHasMore: users.results.length > 50,
    events: events.results.slice(0, 40).map((row) => ({ id: number(row.id), userId: String(row.user_id), email: String(row.email), kind: String(row.kind), titleId: row.title_id == null ? null : String(row.title_id), titleName: row.title_name == null ? null : String(row.title_name), createdAt: number(row.created_at) })),
    eventsHasMore: events.results.length > 40,
    daily: days.map((day) => ({ day, users: number(daily.results.find((row) => row.day === day)?.users) })),
    popular: popular.results.map((row) => ({ id: String(row.id), name: String(row.name), viewers: number(row.viewers), startedVideos: number(row.started_videos) })),
    jobs: jobs.results.map((row) => ({ id: String(row.id), titleName: String(row.name), email: String(row.email), state: String(row.state), percent: optionalNumber(row.percent), updatedAt: number(row.updated_at) })),
  };
}

export async function readAdminUser(userId: string, page: number): Promise<AdminUserDetail | null> {
  const { DB } = await ensureSchema();
  const user = await DB.prepare('SELECT id, email, display_name FROM users WHERE id = ?').bind(userId).first<Row>();
  if (!user) return null;
  const progress = await DB.prepare(`SELECT p.media_id, p.position_seconds, p.duration_seconds, p.updated_at,
    t.id AS title_id, t.name AS title_name, m.episode_title, m.season_number, m.episode_number
    FROM progress p JOIN media m ON m.id = p.media_id JOIN titles t ON t.id = m.title_id
    WHERE p.user_id = ? AND p.position_seconds > 0 AND t.deleting_at IS NULL ORDER BY p.updated_at DESC, p.media_id LIMIT 51 OFFSET ?`).bind(userId, page * 50).all<Row>();
  return {
    user: { id: String(user.id), email: String(user.email), displayName: String(user.display_name) },
    progress: progress.results.slice(0, 50).map((row) => ({ mediaId: String(row.media_id), titleId: String(row.title_id), titleName: String(row.title_name), episodeTitle: row.episode_title == null ? null : String(row.episode_title), seasonNumber: optionalNumber(row.season_number), episodeNumber: optionalNumber(row.episode_number), positionSeconds: number(row.position_seconds), durationSeconds: number(row.duration_seconds), updatedAt: number(row.updated_at) })),
    hasMore: progress.results.length > 50,
  };
}

export function adminPage(value: string | null) {
  if (value == null) return 0;
  if (!/^\d{1,5}$/.test(value)) return null;
  return Number(value);
}
