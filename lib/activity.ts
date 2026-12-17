import { ensureSchema } from './server';

export type ActivityKind = 'visit' | 'play' | 'login' | 'register' | 'upload' | 'ready' | 'edit' | 'delete' | 'cancel';

export async function recordEvent(userId: string, kind: ActivityKind, titleId: string | null = null, titleName: string | null = null) {
  try {
    const { DB } = await ensureSchema();
    const now = Date.now();
    const dedupe = kind === 'visit' ? 30 * 60_000 : kind === 'play' ? 5 * 60_000 : 0;
    await DB.prepare(`INSERT INTO activity_events (user_id, kind, title_id, title_name, created_at)
      SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM activity_events WHERE user_id = ? AND kind = ? AND title_id IS ? AND created_at > ?)`)
      .bind(userId, kind, titleId, titleName?.slice(0, 300) ?? null, now, userId, kind, titleId, now - dedupe).run();
    // Bound only the new analytics log; never touch user accounts or progress.
    await DB.prepare('DELETE FROM activity_events WHERE id IN (SELECT id FROM activity_events WHERE created_at < ? LIMIT 500)').bind(now - 90 * 86400000).run();
  } catch (error) { console.error('activity recording failed', error); }
}

export async function recordPresence(userId: string, surface: string) {
  const { DB } = await ensureSchema();
  const now = Date.now();
  await DB.batch([
    DB.prepare(`INSERT INTO user_activity (user_id, last_seen_at, surface) VALUES (?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at, surface = excluded.surface`).bind(userId, now, surface),
    DB.prepare('INSERT OR IGNORE INTO daily_activity (day, user_id) VALUES (?, ?)').bind(new Date(now).toISOString().slice(0, 10), userId),
  ]);
}
