import assert from 'node:assert/strict';
import test from 'node:test';
import { hlsAdaptiveMasterPlaylist, hlsMasterPlaylist, parseStreamPackage, rewritePackagePlaylist } from '../lib/media-package.ts';

function fixture() {
  return {
    version: 1,
    assets: [
      { name: 'video.m3u8', offset: 0, size: 100 },
      { name: 'video.mp4', offset: 100, size: 1000 },
      { name: 'audio-0.m3u8', offset: 1100, size: 100 },
      { name: 'audio-0.m4a', offset: 1200, size: 500 },
      { name: 'audio-1.m3u8', offset: 1700, size: 100 },
      { name: 'audio-1.m4a', offset: 1800, size: 500 },
      { name: 'subtitle-0.vtt', offset: 2300, size: 100 },
    ],
    video: { playlist: 'video.m3u8', media: 'video.mp4' },
    audioTracks: [
      { id: 'audio-0', label: 'LostFilm', language: 'ru', isDefault: true, playlist: 'audio-0.m3u8', media: 'audio-0.m4a' },
      { id: 'audio-1', label: 'English', language: 'en', isDefault: false, playlist: 'audio-1.m3u8', media: 'audio-1.m4a' },
    ],
    subtitles: [{ id: 'subtitle-0', label: 'Русские', language: 'ru', isDefault: false, asset: 'subtitle-0.vtt' }],
  };
}

test('media packages validate bounded non-overlapping assets and generate alternate audio', () => {
  const manifest = parseStreamPackage(fixture(), 2400);
  const master = hlsMasterPlaylist('12345678-1234-4123-8123-123456789abc', manifest);
  assert.match(master, /TYPE=AUDIO/); assert.match(master, /NAME="LostFilm"/); assert.match(master, /audio-1\.m3u8/);
});

test('package playlists cannot point to an external or unexpected object', () => {
  const safe = '#EXTM3U\n#EXT-X-MAP:URI="video.mp4",BYTERANGE="100@0"\n#EXT-X-BYTERANGE:900@100\nvideo.mp4\n';
  assert.match(rewritePackagePlaylist(safe, 'media', 'video.mp4'), /\/api\/hls\/media\/video\.mp4/);
  assert.throws(() => rewritePackagePlaylist(safe.replace('video.mp4', 'https://evil.test/x.mp4'), 'media', 'video.mp4'), /внешняя/);
  const overlapping = fixture(); overlapping.assets[2].offset = 1000;
  assert.throws(() => parseStreamPackage(overlapping, 2400), /пересекаются/);
});

test('adaptive master starts with the light rendition and keeps authenticated quality URLs', () => {
  const manifest = parseStreamPackage(fixture(), 2400);
  const master = hlsAdaptiveMasterPlaylist('media', [
    { id: null, manifest, width: 1920, height: 1080 },
    { id: 'low-id', manifest, width: 640, height: 360 },
    { id: 'mid-id', manifest, width: 1280, height: 720 },
  ], { id: null, manifest });
  assert.ok(master.indexOf('RESOLUTION=640x360') < master.indexOf('RESOLUTION=1280x720'));
  assert.match(master, /video\.m3u8\?quality=low-id/);
  assert.match(rewritePackagePlaylist('#EXTM3U\nvideo.mp4', 'media', 'video.mp4', 'low-id'), /quality=low-id/);
  assert.throws(() => hlsAdaptiveMasterPlaylist('media', [{ id: 'low-id', manifest }], { id: 'low-id', manifest }, 'missing'), /недоступно/);
});
