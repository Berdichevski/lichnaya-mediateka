export class UploadError extends Error {
  status: number;
  constructor(message: string, status = 0) { super(message); this.status = status; }
}

export async function uploadJson<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !data) throw new UploadError(data?.error ?? (response.status === 413 ? 'Файл превышает допустимый размер запроса.' : 'Не удалось связаться с сайтом. Проверьте соединение.'), response.status);
  return data;
}

// fetch does not expose request-body progress. XHR reports actual transmitted
// bytes; an uploaded body is distinct from a successfully committed release.
export function uploadBody<T>(url: string, method: 'PUT' | 'POST', body: Blob | FormData, signal: AbortSignal, onProgress: (loaded: number, total: number | null) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException('Загрузка отменена.', 'AbortError')); return; }
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const cleanup = () => signal.removeEventListener('abort', abort);
    xhr.open(method, url);
    xhr.timeout = 5 * 60 * 1000;
    if (body instanceof Blob) xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (event) => onProgress(event.loaded, event.lengthComputable ? event.total : null);
    xhr.onload = () => {
      cleanup();
      let data: (T & { error?: string }) | null = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* Error pages may be HTML. */ }
      if (xhr.status >= 200 && xhr.status < 300 && data) resolve(data);
      else reject(new UploadError(data?.error ?? (xhr.status === 413 ? 'Файл превышает допустимый размер запроса.' : 'Не удалось загрузить файл. Попробуйте ещё раз.'), xhr.status));
    };
    xhr.onerror = () => { cleanup(); reject(new UploadError('Соединение прервалось. Проверьте интернет и повторите загрузку.')); };
    xhr.ontimeout = () => { cleanup(); reject(new UploadError('Загрузка слишком долго не отвечает. Проверьте интернет.')); };
    xhr.onabort = () => { cleanup(); reject(new DOMException('Загрузка отменена.', 'AbortError')); };
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(body);
  });
}

export async function uploadVideo(file: File, id: string, chunkSize: number, signal: AbortSignal, onProgress: (sent: number) => void, resume = false) {
  let completedParts = 0;
  if (resume) {
    const checkpoint = await uploadJson<{ state: string; size: number; chunkSize: number; parts: number }>(`/api/uploads/${id}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), cache: 'no-store' });
    if (checkpoint.size !== file.size || checkpoint.chunkSize !== chunkSize || !Number.isSafeInteger(checkpoint.parts) || checkpoint.parts < 0 || checkpoint.parts > Math.ceil(file.size / chunkSize)) throw new UploadError('Контрольная точка загрузки не совпала с файлом.', 409);
    if (checkpoint.state === 'ready' || checkpoint.state === 'used') { onProgress(file.size); return; }
    if (checkpoint.state !== 'uploading') throw new UploadError('Файл уже сохраняется или удаляется. Обновите список загрузок.', 409);
    completedParts = checkpoint.parts;
    onProgress(Math.min(file.size, completedParts * chunkSize));
  }
  for (let offset = completedParts * chunkSize, part = completedParts + 1; offset < file.size; offset += chunkSize, part += 1) {
    const chunk = file.slice(offset, offset + chunkSize);
    for (let attempt = 0; ; attempt += 1) {
      signal.throwIfAborted();
      try {
        await uploadBody(`/api/uploads/${id}?part=${part}`, 'PUT', chunk, signal, (loaded) => onProgress(Math.min(offset + loaded, file.size)));
        break;
      } catch (error) {
        if (signal.aborted || !(error instanceof UploadError) || (error.status > 0 && error.status < 500 && ![409, 408, 429].includes(error.status)) || attempt >= 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 1000));
      }
    }
    onProgress(Math.min(offset + chunkSize, file.size));
  }
  // Completion is idempotent; retry a lost response without uploading again.
  for (let attempt = 0; ; attempt += 1) {
    try { await uploadJson(`/api/uploads/${id}`, { method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]) }); break; }
    catch (error) {
      if (signal.aborted || (error instanceof UploadError && error.status > 0 && error.status < 500) || attempt >= 2) throw error;
    }
  }
}
