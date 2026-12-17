import { ensureSchema } from './server';
import { sha256 } from './invitation';

export function clientAddress(request: Request) {
  return request.headers.get('cf-connecting-ip')?.slice(0, 64) ?? 'unavailable';
}

export async function takeRateLimit(scope: string, identity: string, limit: number, windowMs = 15 * 60 * 1000) {
  const key = await sha256(`${scope}:${identity}`);
  const { DB } = await ensureSchema();
  const now = Date.now();
  const row = await DB.prepare(`INSERT INTO request_limits (bucket_key, attempts, expires_at) VALUES (?1, 1, ?2)
    ON CONFLICT(bucket_key) DO UPDATE SET
      attempts = CASE WHEN request_limits.expires_at <= ?3 THEN 1 ELSE request_limits.attempts + 1 END,
      expires_at = CASE WHEN request_limits.expires_at <= ?3 THEN ?2 ELSE request_limits.expires_at END
    RETURNING attempts, expires_at`).bind(key, now + windowMs, now).first<{ attempts: number; expires_at: number }>();
  if (!row) throw new Error('Rate limit unavailable');
  await DB.prepare('DELETE FROM request_limits WHERE bucket_key IN (SELECT bucket_key FROM request_limits WHERE expires_at < ?1 LIMIT 50)').bind(now).run();
  return row.attempts > limit ? Math.max(1, Math.ceil((row.expires_at - now) / 1000)) : 0;
}

export async function loginRetryAfter(request: Request, email: string) {
  // Check IP first so one client cannot create unlimited per-account buckets.
  const ipWait = await takeRateLimit('login-ip', clientAddress(request), 60);
  return ipWait || await takeRateLimit('login-account', email, 20);
}
