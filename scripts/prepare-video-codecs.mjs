import { createRequire } from 'node:module';
import { mkdir, readFile, copyFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const publicRoot = fileURLToPath(new URL('../public/', import.meta.url));
const generatedRoot = fileURLToPath(new URL('../public/video-codecs/', import.meta.url));
if (resolve(generatedRoot) !== resolve(publicRoot, 'video-codecs')) throw new Error('Unexpected generated codec directory.');
await rm(generatedRoot, { recursive: true, force: true });
const target = new URL('../public/video-codecs/0.12.10-r5/', import.meta.url);
await mkdir(target, { recursive: true });
const coreDir = dirname(require.resolve('@ffmpeg/core')).replace(/umd$/, 'esm');
const coreMtDir = dirname(require.resolve('@ffmpeg/core-mt')).replace(/umd$/, 'esm');
const wrapperDir = join(dirname(require.resolve('@ffmpeg/ffmpeg')), '..', 'esm');
await copyFile(join(coreDir, 'ffmpeg-core.js'), new URL('ffmpeg-core.js', target));
await copyFile(join(coreMtDir, 'ffmpeg-core.js'), new URL('ffmpeg-core-mt.js', target));
await copyFile(join(coreMtDir, 'ffmpeg-core.worker.js'), new URL('ffmpeg-core-mt.worker.js', target));
for (const name of ['const.js', 'errors.js']) await copyFile(join(wrapperDir, name), new URL(name, target));
await copyFile(new URL('video-codec-loader.js', import.meta.url), new URL('codec-loader.js', target));

// Loading a large WASM blob through a blob: URL can leave Chrome waiting for
// the wrapper worker indefinitely after a long conversion queue. Let the
// worker assemble the immutable chunks itself and hand the bytes directly to
// Emscripten instead. This also keeps the page's main thread responsive.
const workerPath = join(wrapperDir, 'worker.js');
const workerSource = await readFile(workerPath, 'utf8');
const loadSignature = 'const load = async ({ coreURL: _coreURL, wasmURL: _wasmURL, workerURL: _workerURL, }) => {';
const coreStart = '    ffmpeg = await self.createFFmpegCore({';
if (!workerSource.includes(loadSignature) || !workerSource.includes(coreStart)) throw new Error('Unexpected ffmpeg worker source.');
const workerWithManifest = workerSource
  .replace('let ffmpeg;', 'import { loadWasm } from "./codec-loader.js";\nlet ffmpeg;')
  .replace(loadSignature, 'const load = async ({ coreURL: _coreURL, wasmURL: _wasmURL, workerURL: _workerURL, wasmManifestURL: _wasmManifestURL, }) => {')
  .replace(coreStart, `    const wasmBinary = _wasmManifestURL ? await loadWasm(_wasmManifestURL) : undefined;
${coreStart}`)
  .replace('        mainScriptUrlOrBlob:', '        wasmBinary,\n        mainScriptUrlOrBlob:')
  .replace('    ffmpeg.setLogger', '    if (wasmBinary) delete ffmpeg.wasmBinary;\n    ffmpeg.setLogger');
await writeFile(new URL('worker.js', target), workerWithManifest);

// Hosted static assets have a per-file limit; the browser reassembles the
// unmodified WASM binary. No user video is sent to a third-party CDN.
const wasm = await readFile(join(coreDir, 'ffmpeg-core.wasm'));
const chunkSize = 8 * 1024 ** 2;
const chunks = [];
for (let offset = 0; offset < wasm.length; offset += chunkSize) {
  const name = `core-${chunks.length}.bin`;
  const data = wasm.subarray(offset, offset + chunkSize);
  await writeFile(new URL(name, target), data);
  chunks.push({ name, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
}
await writeFile(new URL('manifest.json', target), JSON.stringify({ bytes: wasm.length, chunks }));
const wasmMt = await readFile(join(coreMtDir, 'ffmpeg-core.wasm'));
const chunksMt = [];
for (let offset = 0; offset < wasmMt.length; offset += chunkSize) {
  const name = `core-mt-${chunksMt.length}.bin`;
  const data = wasmMt.subarray(offset, offset + chunkSize);
  await writeFile(new URL(name, target), data);
  chunksMt.push({ name, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
}
await writeFile(new URL('manifest-mt.json', target), JSON.stringify({ bytes: wasmMt.length, chunks: chunksMt }));
console.log('Video converter assets ready.');
