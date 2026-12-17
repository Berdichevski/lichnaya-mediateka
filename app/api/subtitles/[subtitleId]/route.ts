import { NextResponse } from 'next/server';
import { getEnv, ensureSchema } from '@/lib/server';
import { getCurrentUser } from '@/app/own-auth';

export const runtime = 'edge';

export async function GET(_request: Request, context: { params: Promise<{ subtitleId: string }> }) {
  if (!await getCurrentUser()) return new NextResponse('Unauthorized', { status: 401 });
  const { subtitleId } = await context.params;
  const runtime = await ensureSchema();
  const row = await runtime.DB.prepare('SELECT s.file_key FROM subtitles s JOIN media m ON m.id = s.media_id JOIN titles t ON t.id = m.title_id WHERE s.id = ?1 AND t.deleting_at IS NULL').bind(subtitleId).first<{ file_key: string }>();
  if (!row) return new NextResponse('Not found', { status: 404 });
  const object = await getEnv().FILES.get(row.file_key);
  if (!object) return new NextResponse('Not found', { status: 404 });
  return new Response(object.body, { headers: { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'private, max-age=3600' } });
}
