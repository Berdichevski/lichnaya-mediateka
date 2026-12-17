import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { isAvi, videoContentType, uploadFileError, MAX_CONVERSION_BYTES, prettySize } from '../lib/video-formats.ts';
import { isAppleCompatibleMp4, videoConversionArguments } from '../lib/avi-options.ts';
import { parseVideoRange, boundedVideoRange, bufferedPercentages, VIDEO_RESPONSE_CHUNK_BYTES } from '../lib/video-ranges.ts';

const playerSource = readFileSync(new URL('../app/watch/[mediaId]/video-player.tsx', import.meta.url), 'utf8');
const nextConfigSource = readFileSync(new URL('../next.config.ts', import.meta.url), 'utf8');

test('external video redirects opt into CORS under cross-origin isolation', () => {
  assert.match(nextConfigSource, /Cross-Origin-Embedder-Policy[^\n]+require-corp/);
  assert.match(playerSource, /<video[^>]+crossOrigin="anonymous"/s);
});

test('AVI detection works with upper-case extensions and missing MIME', () => {
  assert.equal(isAvi({ name: 'Episode.AVI', type: '' }), true);
  assert.equal(isAvi({ name: 'Episode', type: 'video/x-msvideo' }), true);
  assert.equal(videoContentType('Episode.AVI'), 'video/x-msvideo');
  assert.equal(videoContentType('Film.mp4'), 'video/mp4');
  assert.equal(videoContentType('file.exe'), null);
});

test('video responses cap iPad-style huge ranges and initial streaming reads', () => {
  const size = 13_000_000_000;
  assert.deepEqual(boundedVideoRange('bytes=5203558400-12960046465', size), { start: 5_203_558_400, end: 5_203_558_400 + VIDEO_RESPONSE_CHUNK_BYTES - 1 });
  assert.deepEqual(boundedVideoRange('bytes=32047104-', size), { start: 32_047_104, end: 32_047_104 + VIDEO_RESPONSE_CHUNK_BYTES - 1 });
  assert.deepEqual(boundedVideoRange(`bytes=-${VIDEO_RESPONSE_CHUNK_BYTES * 2}`, size), { start: size - VIDEO_RESPONSE_CHUNK_BYTES, end: size - 1 });
  assert.deepEqual(boundedVideoRange(null, size, true), { start: 0, end: VIDEO_RESPONSE_CHUNK_BYTES - 1 });
  assert.equal(boundedVideoRange(null, size, false), null);
});

test('invalid and oversized files are rejected before upload', () => {
  assert.equal(uploadFileError({ name: 'film.avi', size: MAX_CONVERSION_BYTES }), null);
  assert.match(uploadFileError({ name: 'film.mp4', size: 0 }), /пуст/);
  assert.match(uploadFileError({ name: 'film.exe', size: 100 }), /не поддерживается/);
  assert.equal(prettySize(0), '0 Б');
  assert.equal(prettySize(1024 ** 3), '1.0 ГБ');
});

test('only Apple-compatible MP4 H.264/AAC can bypass conversion', () => {
  const compatible = { format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2' }, streams: [
    { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p' },
    { codec_type: 'audio', codec_name: 'aac', channels: 2 },
  ] };
  assert.equal(isAppleCompatibleMp4('film.mp4', compatible), true);
  assert.equal(isAppleCompatibleMp4('film.mkv', compatible), false);
  assert.equal(isAppleCompatibleMp4('film.mp4', { ...compatible, streams: [{ codec_type: 'video', codec_name: 'hevc', pix_fmt: 'yuv420p' }] }), false);
  assert.equal(isAppleCompatibleMp4('film.mp4', { ...compatible, streams: [{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p' }, { codec_type: 'audio', codec_name: 'ac3', channels: 2 }] }), false);
  assert.equal(isAppleCompatibleMp4('film.mp4', { ...compatible, streams: [{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p' }, { codec_type: 'audio', codec_name: 'aac', channels: 6 }] }), false);
});

test('conversion remuxes compatible streams and normalizes incompatible ones', () => {
  const copy = videoConversionArguments('/input/source.mkv', { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p' }, { codec_type: 'audio', codec_name: 'aac', channels: 2 }, 20).join(' ');
  assert.match(copy, /-i \/input\/source\.mkv/);
  assert.match(copy, /-threads 4 -c:v copy/);
  assert.match(copy, /-c:v copy/);
  assert.match(copy, /-c:a copy/);
  const transcode = videoConversionArguments('/input/source.webm', { codec_type: 'video', codec_name: 'vp9', pix_fmt: 'yuv420p' }, { codec_type: 'audio', codec_name: 'opus', channels: 6 }).join(' ');
  assert.match(transcode, /-c:v libx264/);
  assert.match(transcode, /-pix_fmt yuv420p/);
  assert.match(transcode, /-c:a aac/);
  assert.match(transcode, /-ac 2/);
});

test('video HTTP ranges support Safari probes, suffixes and bounds', () => {
  assert.deepEqual(parseVideoRange('bytes=0-1', 100), { start: 0, end: 1 });
  assert.deepEqual(parseVideoRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseVideoRange('bytes=10-', 100), { start: 10, end: 99 });
  assert.deepEqual(parseVideoRange('bytes=80-999', 100), { start: 80, end: 99 });
  assert.deepEqual(parseVideoRange('bytes=-1000', 100), { start: 0, end: 99 });
  for (const range of ['bytes=-0', 'bytes=100-', 'bytes=5-3', 'bytes=1-2,5-6', 'bytes=-', 'hello', 'bytes=1.5-2']) assert.equal(parseVideoRange(range, 100), 'invalid');
  assert.equal(parseVideoRange(null, 100), null);
});

test('buffer bar preserves gaps and clamps to video duration', () => {
  const ranges = { length: 2, start: (i) => [0, 70][i], end: (i) => [25, 110][i] };
  assert.deepEqual(bufferedPercentages(ranges, 100), [{ start: 0, width: 25 }, { start: 70, width: 30 }]);
  assert.deepEqual(bufferedPercentages(ranges, NaN), []);
});
