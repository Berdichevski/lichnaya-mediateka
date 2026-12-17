import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getEventListeners } from 'node:events';
import ts from 'typescript';
import { restorePlaybackState } from '../lib/playback-source.ts';
import { resilientHlsConfig, monitorHls } from '../lib/hls-resilience.ts';

const source = ts.transpileModule(await readFile(new URL('../lib/adaptive-playback.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText.replace(/^import[^\n]+;$/gm, '')
  .replace("await import('hls.js')", 'await globalThis.__adaptiveTest.load()');
const state = { position: 0, playing: true, rate: 1.5, volume: .4, muted: false, tracks: [] };

class Video extends EventTarget {
  readyState = 0; currentTime = 0; duration = 100; textTracks = []; nativeLoads = 0;
  constructor(native) { super(); this.native = native; }
  canPlayType() { return this.native ? 'maybe' : ''; }
  pause() { this.paused = true; }
  play() { this.paused = false; return Promise.resolve(); }
  load() { this.nativeLoads++; this.readyState = 0; queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event('loadedmetadata')); }); }
}

async function setup({ supported = true, fail = false, pending = false, importFails = false } = {}) {
  const instances = [];
  class Hls {
    static Events = { MANIFEST_PARSED: 'manifest', ERROR: 'error', LEVEL_SWITCHED: 'level' };
    static DefaultConfig = { loader: class {} };
    static isSupported() { return supported; }
    handlers = new Map(); audioTracks = [{}, {}];
    constructor() { instances.push(this); }
    on(event, handler) { this.handlers.set(event, handler); }
    off(event) { this.handlers.delete(event); }
    attachMedia(video) { this.video = video; }
    loadSource(src) {
      this.src = src;
      if (pending) return;
      queueMicrotask(() => {
        if (fail) this.handlers.get('error')?.('error', { fatal: true });
        else { this.video.readyState = 1; this.handlers.get('manifest')?.(); }
      });
    }
    destroy() { this.destroyed = true; }
  }
  globalThis.__adaptiveTest = { restorePlaybackState, resilientHlsConfig, monitorHls, load: async () => {
    if (importFails) throw new Error('chunk unavailable');
    return { default: Hls };
  } };
  const code = 'const { restorePlaybackState, resilientHlsConfig, monitorHls } = globalThis.__adaptiveTest;\n' + source;
  return { instances, api: await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64') + '#' + Math.random()) };
}

test('HLS.js takes priority even when native HLS is available; audio uses its controller', async () => {
  const { api, instances } = await setup();
  const video = new Video(true);
  const result = await api.replaceAdaptiveVideoSource(video, '/master.m3u8', state);
  assert.equal(result.hls, instances[0]); assert.equal(video.nativeLoads, 0);
  assert.equal(video.paused, false); assert.equal(video.playbackRate, 1.5);
  api.selectAdaptiveAudio(video, result.hls, 1);
  assert.equal(result.hls.audioTrack, 1);
});

test('unsupported HLS.js uses native HLS and native audio tracks', async () => {
  const { api, instances } = await setup({ supported: false });
  const video = new Video(true); video.audioTracks = [{ enabled: true }, { enabled: false }];
  const result = await api.replaceAdaptiveVideoSource(video, '/master.m3u8', state);
  assert.equal(result.hls, null); assert.equal(instances.length, 0); assert.equal(video.nativeLoads, 1);
  api.selectAdaptiveAudio(video, null, 1);
  assert.deepEqual(video.audioTracks.map(t => t.enabled), [false, true]);
});

for (const reason of ['fail', 'importFails']) test(`native fallback survives ${reason}`, async () => {
  const { api, instances } = await setup({ [reason]: true });
  const video = new Video(true);
  assert.equal((await api.replaceAdaptiveVideoSource(video, '/master.m3u8', state)).hls, null);
  assert.equal(video.nativeLoads, 1);
  if (instances.length) assert.equal(instances[0].destroyed, true);
});

test('no supported engine reports a clear error', async () => {
  const { api } = await setup({ supported: false });
  await assert.rejects(api.replaceAdaptiveVideoSource(new Video(false), '/master', state), /не поддерживает HLS/);
});

test('cancelling a pending manifest cleans listeners and never starts native fallback', async () => {
  const { api, instances } = await setup({ pending: true });
  const video = new Video(true); const controller = new AbortController();
  const result = api.replaceAdaptiveVideoSource(video, '/master', state, controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(instances[0].destroyed, true); assert.equal(video.nativeLoads, 0);
  assert.equal(instances[0].handlers.size, 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});
