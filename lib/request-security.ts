export class RequestError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

export function requestOriginAllowed(request: Request) {
  const origin = request.headers.get('origin');
  if (request.headers.get('sec-fetch-site') === 'cross-site') return false;
  return !origin || origin === new URL(request.url).origin;
}

export function assertSameOrigin(request: Request) {
  if (!requestOriginAllowed(request)) throw new RequestError('Выполните действие на сайте RenFlix.', 403);
}

export async function readLimitedBytes(source: Request | Response, limit: number) {
  const length = source.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) { await source.body?.cancel(); throw new RequestError('Слишком большой запрос или ответ.', 413); }
  const reader = source.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) { await reader.cancel(); throw new RequestError('Слишком большой запрос или ответ.', 413); }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  assertSameOrigin(request);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) throw new RequestError('Неверный формат запроса.', 415);
  const bytes = await readLimitedBytes(request, 8 * 1024);
  try {
    const body = JSON.parse(new TextDecoder().decode(bytes));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body as Record<string, unknown>;
  } catch { throw new RequestError('Неверный формат запроса.', 400); }
}

export async function readLimitedForm(request: Request) {
  assertSameOrigin(request);
  const contentType = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType)) throw new RequestError('Неверный формат загрузки.', 415);
  const bytes = await readLimitedBytes(request, 16 * 1024 ** 2);
  try { return await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData(); }
  catch { throw new RequestError('Неверный формат загрузки.', 400); }
}

export function safeReturnPath(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020\u007f]/.test(value)) return '/';
  try {
    const url = new URL(value, 'https://renflix.invalid');
    if (url.origin !== 'https://renflix.invalid') return '/';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch { return '/'; }
}
