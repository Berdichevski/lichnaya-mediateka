import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { aviConversionArguments, hlsAudioArguments, hlsVideoArguments, isConvertibleTextSubtitle, subtitleExtractionArguments } from '../lib/avi-options.ts';
import { conversionCoreModes, MULTI_THREAD_STARTUP_TIMEOUT_MS, SINGLE_THREAD_STARTUP_TIMEOUT_MS } from '../lib/video-conversion-mode.ts';

const require = createRequire(import.meta.url);
const converterSource = await readFile(new URL('../lib/convert-video.ts', import.meta.url), 'utf8');
const codecBuildSource = await readFile(new URL('../scripts/prepare-video-codecs.mjs', import.meta.url), 'utf8');
const staticHeaders = await readFile(new URL('../public/_headers', import.meta.url), 'utf8');

test('the shipped WASM converts MPEG-4/PCM AVI to complete H.264/AAC MP4', async () => {
  globalThis.self = { location: { href: 'https://renflix.test/video-codecs/ffmpeg-core.js' } };
  const createCore = require('@ffmpeg/core');
  const core = await createCore({ wasmBinary: await readFile(require.resolve('@ffmpeg/core/wasm')) });
  const logs = [];
  core.setLogger(({ message }) => logs.push(message));
  const run = (...args) => { core.exec('-nostdin', '-y', ...args); const result = core.ret; core.reset(); assert.equal(result, 0); };
  core.FS.mkdir('/input');
  core.FS.writeFile('/frames.rgb', new Uint8Array(64 * 48 * 3 * 5).fill(90));
  core.FS.writeFile('/sound.pcm', new Uint8Array(8000 * 2));
  run('-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', '64x48', '-framerate', '5', '-i', '/frames.rgb', '-f', 's16le', '-ar', '8000', '-ac', '1', '-i', '/sound.pcm', '-t', '1', '-c:v', 'mpeg4', '-c:a', 'pcm_s16le', '/input/video.avi');
  const avi = core.FS.readFile('/input/video.avi');
  assert.equal(new TextDecoder().decode(avi.slice(8, 12)), 'AVI ');
  core.ffprobe('-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,pix_fmt', '-of', 'json', '/input/video.avi', '-o', '/input.json');
  core.reset();
  const input = JSON.parse(core.FS.readFile('/input.json', { encoding: 'utf8' }));
  run(...aviConversionArguments(input.streams.find((stream) => stream.codec_type === 'video'), input.streams.find((stream) => stream.codec_type === 'audio')));
  core.ffprobe('-v', 'error', '-show_entries', 'format=duration:stream=codec_name,pix_fmt', '-of', 'json', '/output.mp4', '-o', '/probe.json');
  const probe = JSON.parse(core.FS.readFile('/probe.json', { encoding: 'utf8' }));
  assert.equal(probe.streams[0].codec_name, 'h264');
  assert.equal(probe.streams[0].pix_fmt, 'yuv420p');
  assert.equal(probe.streams[1].codec_name, 'aac');
  assert.ok(Number(probe.format.duration) >= 1);
  const output = Buffer.from(core.FS.readFile('/output.mp4'));
  assert.ok(output.indexOf('moov') < output.indexOf('mdat'), 'faststart metadata precedes video payload');
  const inputVideo = { ...input.streams.find((stream) => stream.codec_type === 'video'), index: 0 };
  const inputAudio = { ...input.streams.find((stream) => stream.codec_type === 'audio'), index: 1 };
  run(...hlsVideoArguments('/input/video.avi', inputVideo));
  run(...hlsAudioArguments('/input/video.avi', inputAudio, 0));
  assert.match(core.FS.readFile('/video.m3u8', { encoding: 'utf8' }), /#EXT-X-MAP:URI="video\.mp4"/);
  assert.match(core.FS.readFile('/audio-0.m3u8', { encoding: 'utf8' }), /#EXT-X-MAP:URI="audio-0\.m4a"/);
  assert.ok(core.FS.readFile('/video.mp4').byteLength > 0);
  assert.ok(core.FS.readFile('/audio-0.m4a').byteLength > 0);
  core.FS.unlink('/video.m3u8'); core.FS.unlink('/video.mp4');
  run(...hlsVideoArguments('/input/video.avi', inputVideo, undefined, 24));
  core.ffprobe('-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', '/video.mp4', '-o', '/scaled.json'); core.reset();
  const scaled = JSON.parse(core.FS.readFile('/scaled.json', { encoding: 'utf8' }));
  assert.equal(scaled.streams[0].height, 24); assert.equal(scaled.streams[0].width % 2, 0);
});

test('AVI conversion caps encoder threads and preserves the copy fast path', () => {
  const args = aviConversionArguments({ codec_type: 'video', codec_name: 'mpeg4', pix_fmt: 'yuv420p' }, { codec_type: 'audio', codec_name: 'pcm_s16le' }, 99);
  const input = args.slice(0, args.indexOf('-i'));
  const output = args.slice(args.indexOf('-i') + 2);
  assert.deepEqual(input.slice(input.indexOf('-threads'), input.indexOf('-threads') + 2), ['-threads', '2']);
  assert.deepEqual(output.slice(output.indexOf('-threads'), output.indexOf('-threads') + 2), ['-threads', '4']);
  assert.equal(input[input.indexOf('-filter_threads') + 1], '1');
  assert.equal(input[input.indexOf('-filter_complex_threads') + 1], '1');
  const copy = aviConversionArguments({ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p' }, { codec_type: 'audio', codec_name: 'aac' }, 4).join(' ');
  assert.match(copy, /-c:v copy/); assert.match(copy, /-c:a copy/);
});

test('browser conversion falls back to the single-threaded core when multithreading is available', () => {
  assert.deepEqual(conversionCoreModes(true, true), [true, false]);
  assert.deepEqual(conversionCoreModes(true, false), [false]);
  assert.deepEqual(conversionCoreModes(false, true), [false]);
  assert.ok(MULTI_THREAD_STARTUP_TIMEOUT_MS < SINGLE_THREAD_STARTUP_TIMEOUT_MS);
});

test('browser conversion loads immutable WASM chunks inside the hosted worker', () => {
  assert.match(converterSource, /classWorkerURL/);
  assert.match(converterSource, /wasmManifestURL/);
  assert.match(converterSource, /VideoWorkerClient/);
  assert.match(converterSource, /CODEC_REVISION/);
  assert.match(converterSource, /0\.12\.10-r5/);
  assert.doesNotMatch(converterSource, /URL\.createObjectURL\(wasmBlob\)/);
  assert.match(codecBuildSource, /loadWasm\(_wasmManifestURL\)/);
  assert.match(codecBuildSource, /delete ffmpeg\.wasmBinary/);
});

test('background renditions always encode to a bounded even H.264 size', () => {
  const args = hlsVideoArguments('/input/source.mkv', { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p' }, 4, 360).join(' ');
  assert.match(args, /libx264/); assert.doesNotMatch(args, /-c:v copy/);
  assert.match(args, /scale=-2:min\(ih\\,360\)/);
  assert.match(args, /single_file\+independent_segments/);
});

test('a long upload queue reuses one converter and releases per-episode output files', () => {
  assert.match(converterSource, /let sharedConverter/);
  assert.match(converterSource, /sharedConverter\?\.engine.loaded && \(!singleThread \|\| !sharedConverter.multiThread\)/);
  assert.match(converterSource, /await clearOutputs\(engine\)/);
  assert.match(converterSource, /ffmpeg\.off\('log'/);
  assert.match(converterSource, /if \(!succeeded\) discardConverter\(ffmpeg\)/);
});

test('static header configuration remains defensive, not a prerequisite for worker bootstrap', () => {
  assert.match(staticHeaders, /\/_next\/static\/\*/);
  assert.match(staticHeaders, /\/video-codecs\/\*/);
  assert.equal((staticHeaders.match(/Cross-Origin-Embedder-Policy: require-corp/g) ?? []).length, 2);
});

test('HLS conversion maps explicit MKV streams and preserves alternate audio independently', () => {
  const video = hlsVideoArguments('/input/show.mkv', { index: 2, codec_type: 'video', codec_name: 'hevc', pix_fmt: 'yuv420p10le' }, 8).join(' ');
  const audio = hlsAudioArguments('/input/show.mkv', { index: 5, codec_type: 'audio', codec_name: 'ac3', channels: 6 }, 1, 8).join(' ');
  const subtitle = subtitleExtractionArguments('/input/show.mkv', { index: 7, codec_type: 'subtitle', codec_name: 'ass' }, 0).join(' ');
  assert.match(video, /-map 0:2/); assert.match(video, /-c:v libx264/); assert.match(video, /single_file\+independent_segments/);
  assert.match(audio, /-map 0:5/); assert.match(audio, /-c:a aac/); assert.match(audio, /audio-1\.m4a/);
  assert.match(subtitle, /-map 0:7/); assert.match(subtitle, /-c:s webvtt/);
  assert.equal(isConvertibleTextSubtitle({ codec_type: 'subtitle', codec_name: 'ass' }), true);
  assert.equal(isConvertibleTextSubtitle({ codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle' }), false);
});
