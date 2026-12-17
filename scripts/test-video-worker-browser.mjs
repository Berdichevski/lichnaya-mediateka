// Targeted Chrome regression. Isolated profile, synthetic 1-second video only.
// Static worker responses intentionally omit COEP, exactly like Sites hosting.
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import ts from 'typescript';

const root = resolve(import.meta.dirname, '..');
const remote = process.env.RENFLIX_SMOKE_ORIGIN;
if (remote && (new URL(remote).origin !== remote || new URL(remote).protocol !== 'https:')) throw new Error('Set an HTTPS origin for a RenFlix deployment you control.');
const client = ts.transpileModule(await readFile(join(root, 'lib/video-worker-client.ts'), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
let failedChunk = false;
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (path === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
      response.end('<!doctype html><title>RenFlix worker regression</title>'); return;
    }
    if (path === '/client.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(client); return; }
    if (path === '/broken.js') { response.setHeader('Content-Type', 'text/javascript'); response.end('throw new Error("injected worker failure")'); return; }
    if (path === '/hang.js') { response.setHeader('Content-Type', 'text/javascript'); response.end('self.onmessage = () => {};'); return; }
    if (!/^\/video-codecs\/0\.12\.10-r5\/[a-z0-9.-]+$/.test(path)) { response.writeHead(404).end(); return; }
    // Exercise the real download retry, not a mocked FFmpeg.
    if (path.endsWith('/core-mt-0.bin') && !failedChunk) { failedChunk = true; response.writeHead(503).end(); return; }
    const bytes = await readFile(join(root, 'public', path));
    response.setHeader('Content-Type', path.endsWith('.js') ? 'text/javascript' : path.endsWith('.json') ? 'application/json' : 'application/octet-stream');
    response.end(bytes);
  } catch { response.writeHead(500).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = remote || `http://127.0.0.1:${server.address().port}`;
const profile = await mkdtemp(join(tmpdir(), 'renflix-worker-regression-'));
const chrome = spawn(process.env.CHROME_BINARY || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore', windowsHide: true });
let ws;
const pending = new Map();
let sequence = 0;
function command(method, params = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 240_000);
    pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
  });
}
try {
  let port;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; break; } catch { await delay(100); }
  }
  if (!port) throw new Error('Isolated Chrome did not start.');
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
  await once(ws, 'open');
  ws.addEventListener('close', () => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('Isolated browser closed')); }
    pending.clear();
  });
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data); const job = pending.get(message.id);
    if (message.method === 'Runtime.consoleAPICalled') console.log(...message.params.args.map((arg) => arg.value ?? arg.description));
    if (!job) return;
    pending.delete(message.id); clearTimeout(job.timer);
    if (message.error) job.reject(new Error(JSON.stringify(message.error))); else job.resolve(message.result);
  });
  await command('Runtime.enable');
  await command('Page.navigate', { url: origin });
  for (let attempt = 0; attempt < 100; attempt++) {
    const ready = await command('Runtime.evaluate', { expression: `location.origin === ${JSON.stringify(origin)} && document.readyState === 'complete'`, returnByValue: true });
    if (ready.result.value) break;
    await delay(100);
  }
  const outcome = await command('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: `(${async function run(clientSource) {
    const clientURL = URL.createObjectURL(new Blob([clientSource], { type: 'text/javascript' }));
    const { VideoWorkerClient } = await import(clientURL);
    URL.revokeObjectURL(clientURL);
    const base = location.origin + '/video-codecs/0.12.10-r5/';
    const results = { isolated: crossOriginIsolated, modes: [] };
    results.staticEntry = await new Promise((resolve) => {
      const worker = new Worker(base + 'worker.js', { type: 'module' });
      const timer = setTimeout(() => { worker.terminate(); resolve('unexpected timeout'); }, 5000);
      worker.onerror = (event) => { event.preventDefault(); clearTimeout(timer); worker.terminate(); resolve('blocked'); };
    });
    console.log('Static worker baseline:', results.staticEntry);
    for (const multi of [true, false]) {
      const engine = new VideoWorkerClient();
      try {
        console.log('Starting mode:', multi ? 'multi' : 'single');
        engine.on('log', ({ message }) => { if (message.startsWith('Загрузка')) console.log(message); });
        await engine.load({ classWorkerURL: base + 'worker.js', coreURL: base + (multi ? 'ffmpeg-core-mt.js' : 'ffmpeg-core.js'), wasmManifestURL: base + (multi ? 'manifest-mt.json' : 'manifest.json'), ...(multi ? { workerURL: base + 'ffmpeg-core-mt.worker.js' } : {}) }, { signal: new AbortController().signal, timeout: 120000 });
        console.log('Core loaded');
        await engine.createDir('/input');
        const frames = new File([new Uint8Array(64 * 48 * 3 * 5).fill(90)], 'frames.rgb');
        await engine.mount('WORKERFS', { blobs: [{ name: frames.name, data: frames }] }, '/input');
        const args = ['-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', '64x48', '-framerate', '5', '-i', '/input/frames.rgb', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', multi ? '2' : '1', '/output.mp4'];
        const first = await engine.exec(args);
        await engine.ffprobe(['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,pix_fmt', '-of', 'json', '/output.mp4', '-o', '/probe.json']);
        const probe = JSON.parse(await engine.readFile('/probe.json', 'utf8'));
        const output = await engine.readFile('/output.mp4');
        await engine.deleteFile('/output.mp4');
        const reused = await engine.exec(args);
        await engine.unmount('/input');
        results.modes.push({ multi, first, reused, bytes: output.byteLength, probe });
      } finally { engine.terminate(); }
    }
    const broken = new VideoWorkerClient();
    const brokenURL = URL.createObjectURL(new Blob(['throw new Error("injected worker failure");'], { type: 'text/javascript' }));
    const start = performance.now();
    try { await broken.load({ classWorkerURL: brokenURL }, { signal: new AbortController().signal, timeout: 500 }); }
    catch (error) { results.broken = { message: error.message, elapsed: performance.now() - start, loaded: broken.loaded }; }
    URL.revokeObjectURL(brokenURL);
    const hung = new VideoWorkerClient();
    const hungURL = URL.createObjectURL(new Blob(['self.onmessage = () => {};'], { type: 'text/javascript' }));
    try { await hung.load({ classWorkerURL: hungURL }, { signal: new AbortController().signal, timeout: 100 }); }
    catch (error) { results.hung = { message: error.message, loaded: hung.loaded }; }
    URL.revokeObjectURL(hungURL);
    results.cleanup = await hung.deleteFile('/missing').then(() => 'unexpected success', () => 'rejected');
    return results;
  }.toString()})(${JSON.stringify(client)})` });
  if (outcome.exceptionDetails) throw new Error(JSON.stringify(outcome.exceptionDetails));
  const result = outcome.result.value;
  assert.equal(result.isolated, true);
  assert.equal(result.staticEntry, 'blocked');
  for (const mode of result.modes) {
    assert.equal(mode.first, 0); assert.equal(mode.reused, 0); assert.ok(mode.bytes > 0);
    assert.equal(mode.probe.streams[0].codec_name, 'h264'); assert.equal(mode.probe.streams[0].pix_fmt, 'yuv420p');
    assert.ok(Number(mode.probe.format.duration) >= 1);
  }
  assert.equal(result.broken.loaded, false); assert.ok(result.broken.elapsed < 5000); assert.match(result.broken.message, /injected worker failure/);
  assert.equal(result.hung.loaded, false); assert.equal(result.cleanup, 'rejected'); if (!remote) assert.equal(failedChunk, true);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error('Worker browser regression failed:', error);
  throw error;
} finally {
  if (ws?.readyState === WebSocket.OPEN) await command('Browser.close').catch(() => {});
  ws?.close();
  for (const request of pending.values()) clearTimeout(request.timer);
  if (chrome.exitCode === null) { await Promise.race([once(chrome, 'exit'), delay(5000)]); if (chrome.exitCode === null) chrome.kill(); }
  server.closeAllConnections(); server.close();
  // Only this mkdtemp-created disposable profile, never a user's browser data.
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
