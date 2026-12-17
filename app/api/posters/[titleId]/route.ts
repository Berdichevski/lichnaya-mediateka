import { getCurrentUser } from '@/app/own-auth';
import { ensureSchema } from '@/lib/server';
import { validUploadId } from '@/lib/uploads';

export const runtime = 'edge';

export async function GET(request: Request, context: { params: Promise<{ titleId: string }> }) {
  if (!await getCurrentUser()) return new Response('Unauthorized', { status: 401 });
  const { titleId } = await context.params;
  if (!validUploadId(titleId)) return new Response('Not found', { status: 404 });
  try {
    const { DB, FILES } = await ensureSchema();
    const title = await DB.prepare('SELECT poster_key FROM titles WHERE id = ? AND deleting_at IS NULL').bind(titleId).first<{ poster_key: string | null }>();
    if (!title?.poster_key) return new Response('Not found', { status: 404 });
    const object = request.method === 'HEAD' ? await FILES.head(title.poster_key) : await FILES.get(title.poster_key);
    if (!object) return new Response('Not found', { status: 404 });
    return new Response(request.method === 'HEAD' ? null : (object as R2ObjectBody).body, { headers: {
      'Content-Type': object.httpMetadata?.contentType ?? 'image/jpeg', 'Content-Length': String(object.size),
      'Cache-Control': 'private, no-cache', 'ETag': object.httpEtag, 'X-Content-Type-Options': 'nosniff',
    } });
  } catch { return new Response('Poster unavailable', { status: 503 }); }
}

export async function HEAD(request: Request, context: { params: Promise<{ titleId: string }> }) { return GET(request, context); }
