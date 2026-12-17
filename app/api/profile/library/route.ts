import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/app/own-auth';
import { ensureSchema } from '@/lib/server';
import type { ProfileTitle } from '@/lib/profile-library';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Войдите в RenFlix.' }, { status: 401 });
  try {
    const { DB } = await ensureSchema();
    const rows = await DB.prepare(`SELECT t.id, t.name, t.kind, t.updated_at, t.poster_key, t.deleting_at, u.display_name AS owner_name, u.email AS owner_email,
      (SELECT COUNT(*) FROM media WHERE title_id = t.id) AS media_count,
      (SELECT COALESCE(SUM(size_bytes), 0) FROM media WHERE title_id = t.id) +
      (SELECT COALESCE(SUM(v.size_bytes), 0) FROM media_variants v JOIN media m ON m.id = v.media_id WHERE m.title_id = t.id) AS video_bytes,
      EXISTS (SELECT 1 FROM processing_jobs j WHERE j.title_id = t.id AND j.state IN ('queued', 'preparing', 'converting', 'uploading', 'saving')) AS processing
      FROM titles t LEFT JOIN users u ON u.id = t.owner_id WHERE (t.owner_id = ? OR ? = 1) ORDER BY t.created_at DESC`).bind(user.userId, Number(user.isAdmin)).all<Record<string, unknown>>();
    const titles: ProfileTitle[] = rows.results.map((row) => ({
      id: String(row.id), name: String(row.name), kind: row.kind as 'film' | 'series',
      updatedAt: Number(row.updated_at), mediaCount: Number(row.media_count), videoBytes: Number(row.video_bytes),
      processing: Boolean(row.processing), deleting: row.deleting_at != null,
      ...(user.isAdmin ? { ownerName: row.owner_name ? String(row.owner_name) : null, ownerEmail: row.owner_email ? String(row.owner_email) : null } : {}),
      posterUrl: row.poster_key && row.deleting_at == null ? `/api/posters/${row.id}?v=${row.updated_at}` : null,
    }));
    return NextResponse.json({ titles }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('profile library failed', error);
    return NextResponse.json({ error: 'Не удалось получить список загрузок.' }, { status: 503 });
  }
}
