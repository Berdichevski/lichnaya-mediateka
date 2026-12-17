// Executed in the converter worker, not on the page's main thread.
async function download(url, decode) {
  let failure;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(25_000), cache: attempt ? 'reload' : 'default' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await decode(response);
    } catch (error) {
      failure = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw new Error(`Не удалось загрузить ${new URL(url).pathname.split('/').pop()}: ${String(failure)}`);
}

export async function loadWasm(manifestAddress) {
  const manifestURL = new URL(manifestAddress);
  const manifest = await download(manifestURL, (response) => response.json());
  if (!Number.isSafeInteger(manifest.bytes) || manifest.bytes < 8 || manifest.bytes > 100 * 1024 ** 2 ||
    !Array.isArray(manifest.chunks) || !manifest.chunks.length || manifest.chunks.length > 16 ||
    manifest.chunks.some((chunk) => !/^core(?:-mt)?-\d+\.bin$/.test(chunk.name) || !Number.isSafeInteger(chunk.bytes) || chunk.bytes <= 0 || !/^[a-f0-9]{64}$/.test(chunk.sha256)) ||
    manifest.chunks.reduce((sum, chunk) => sum + chunk.bytes, 0) !== manifest.bytes) throw new Error('Описание обработчика повреждено.');
  const wasm = new Uint8Array(manifest.bytes);
  let offset = 0;
  for (const chunk of manifest.chunks) {
    const url = new URL(chunk.name, manifestURL);
    url.search = manifestURL.search;
    const bytes = await download(url, async (response) => {
      const data = new Uint8Array(await response.arrayBuffer());
      if (data.byteLength !== chunk.bytes) throw new Error('Файл модуля получен не полностью.');
      const digest = await crypto.subtle.digest('SHA-256', data);
      const hash = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
      if (hash !== chunk.sha256) throw new Error('Контрольная сумма модуля не совпала.');
      return data;
    });
    wasm.set(bytes, offset);
    offset += bytes.byteLength;
    self.postMessage({ type: 'LOG', data: { type: 'info', message: `Загрузка обработчика: ${Math.round(offset / manifest.bytes * 100)}%` } });
  }
  return wasm;
}
