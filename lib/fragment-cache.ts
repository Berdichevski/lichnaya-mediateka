// Only called AFTER session and live catalog access checks. These synthetic
// keys have no public route; the HTTP response never carries a public TTL.
export const MAX_CACHED_FRAGMENT = 8 * 1024 * 1024;
export const privateMediaHeaders = {
  'Cache-Control': 'private, no-store, no-transform',
  'CDN-Cache-Control': 'no-store',
  'Cloudflare-CDN-Cache-Control': 'no-store',
};

export async function fragmentCacheKey(origin: string, fileKey: string, offset: number, length: number) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([fileKey, offset, length])));
  const id = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  return new Request(new URL(`/__renflix_fragment_cache__/${id}`, origin));
}

export async function readCachedFragment(cache: Cache | undefined, origin: string, fileKey: string, offset: number, length: number) {
  if (!cache || length > MAX_CACHED_FRAGMENT) return { key: null, response: undefined };
  try {
    const key = await fragmentCacheKey(origin, fileKey, offset, length);
    const response = await cache.match(key);
    return { key, response: response?.status === 200 && Number(response.headers.get('Content-Length')) === length ? response : undefined };
  } catch { return { key: null, response: undefined }; }
}

export async function storeCachedFragment(cache: Cache, key: Request, response: Response, length: number) {
  if (length > MAX_CACHED_FRAGMENT) return;
  // Cache API rejects 206. Store the complete requested fragment under its
  // exact offset/length key as 200, then restore Range semantics on delivery.
  const headers = new Headers({ 'Content-Length': String(length), 'Cache-Control': 'public, max-age=3600', 'Content-Type': 'application/octet-stream' });
  try { await cache.put(key, new Response(response.body, { status: 200, headers })); }
  catch { /* A cache failure must not interrupt streaming from storage. */ }
}
