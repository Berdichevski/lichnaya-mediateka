import { ensureSchema } from './server';
import { sha256 } from './invitation';

const WINDOW_MS = 15 * 60 * 1000;
const LIMIT = 20;

export async function registrationRetryAfter(request: Request) {
  // CF-Connecting-IP is supplied by Cloudflare, not a caller-controlled
  // X-Forwarded-For chain. A missing address uses a conservative shared bucket.
  const address = request.headers.get('cf-connecting-ip')?.slice(0, 64) ?? 'unavailable';
  const key = await sha256(`registration:${address}`);
  const { DB } = await ensureSchema();
  const now = Date.now();
  const row = await DB.prepare(`INSERT INTO registration_attempts (bucket_key, attempts, expires_at) VALUES (?1, 1, ?2)
    ON CONFLICT(bucket_key) DO UPDATE SET
      attempts = CASE WHEN registration_attempts.expires_at <= ?3 THEN 1 ELSE registration_attempts.attempts + 1 END,
      expires_at = CASE WHEN registration_attempts.expires_at <= ?3 THEN ?2 ELSE registration_attempts.expires_at END
    RETURNING attempts, expires_at`).bind(key, now + WINDOW_MS, now).first<{ attempts: number; expires_at: number }>();
  await DB.prepare('DELETE FROM registration_attempts WHERE bucket_key IN (SELECT bucket_key FROM registration_attempts WHERE expires_at < ?1 LIMIT 50)').bind(now).run();
  if (!row) throw new Error('Registration rate limit unavailable');
  return row.attempts > LIMIT ? Math.max(1, Math.ceil((row.expires_at - now) / 1000)) : 0;
}
