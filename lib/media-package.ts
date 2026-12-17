export const MAX_PACKAGE_AUDIO_TRACKS = 8;
export const MAX_PACKAGE_SUBTITLE_TRACKS = 8;
export const MAX_PACKAGE_PLAYLIST_BYTES = 512 * 1024;
export const MAX_PACKAGE_SUBTITLE_BYTES = 2 * 1024 * 1024;

export type PackageAsset = { name: string; offset: number; size: number };
export type PackageAudioTrack = {
  id: string;
  label: string;
  language: string;
  isDefault: boolean;
  playlist: string;
  media: string;
};
export type PackageSubtitleTrack = {
  id: string;
  label: string;
  language: string;
  isDefault: boolean;
  asset: string;
};
export type StreamPackage = {
  version: 1;
  assets: PackageAsset[];
  video: { playlist: string; media: string };
  audioTracks: PackageAudioTrack[];
  subtitles: PackageSubtitleTrack[];
};

const ASSET_NAME = /^(?:video\.(?:m3u8|mp4)|audio-[0-7]\.(?:m3u8|m4a)|subtitle-[0-7]\.vtt)$/;
const TRACK_ID = /^(?:audio|subtitle)-[0-7]$/;
const LANGUAGE = /^[a-z]{2,3}(?:-[A-Z]{2})?$/;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Некорректный пакет медиадорожек.');
  return value as Record<string, unknown>;
}
function text(value: unknown, max = 100) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('Некорректное название медиадорожки.');
  return value;
}
function assetName(value: unknown) {
  const name = text(value, 64);
  if (!ASSET_NAME.test(name)) throw new Error('Некорректный файл медиапакета.');
  return name;
}
function trackId(value: unknown, prefix: 'audio' | 'subtitle') {
  const id = text(value, 20);
  if (!TRACK_ID.test(id) || !id.startsWith(`${prefix}-`)) throw new Error('Некорректная медиадорожка.');
  return id;
}
function language(value: unknown) {
  const result = text(value, 12);
  if (!LANGUAGE.test(result)) throw new Error('Некорректный язык медиадорожки.');
  return result;
}

/** Strictly validates all offsets before an uploaded package may become playable. */
export function parseStreamPackage(value: unknown, totalSize: number): StreamPackage {
  if (!Number.isSafeInteger(totalSize) || totalSize < 1) throw new Error('Некорректный размер медиапакета.');
  const root = object(value);
  if (root.version !== 1 || !Array.isArray(root.assets) || !Array.isArray(root.audioTracks) || !Array.isArray(root.subtitles)) throw new Error('Неизвестный формат медиапакета.');
  if (root.assets.length < 4 || root.assets.length > 2 + MAX_PACKAGE_AUDIO_TRACKS * 2 + MAX_PACKAGE_SUBTITLE_TRACKS) throw new Error('Некорректное количество файлов медиапакета.');
  const names = new Set<string>();
  const assets = root.assets.map((value) => {
    const row = object(value);
    const name = assetName(row.name);
    const offset = row.offset;
    const size = row.size;
    if (names.has(name) || !Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || Number(offset) < 0 || Number(size) < 1 || Number(offset) + Number(size) > totalSize) throw new Error('Повреждён медиапакет.');
    names.add(name);
    return { name, offset: Number(offset), size: Number(size) };
  });
  const sorted = [...assets].sort((a, b) => a.offset - b.offset);
  for (let index = 1; index < sorted.length; index += 1) if (sorted[index].offset < sorted[index - 1].offset + sorted[index - 1].size) throw new Error('Файлы медиапакета пересекаются.');
  const videoRow = object(root.video);
  const video = { playlist: assetName(videoRow.playlist), media: assetName(videoRow.media) };
  if (video.playlist !== 'video.m3u8' || video.media !== 'video.mp4') throw new Error('Некорректная видеодорожка.');
  const audioTracks = root.audioTracks.map((value, index) => {
    const row = object(value);
    const id = trackId(row.id, 'audio');
    const playlist = assetName(row.playlist);
    const media = assetName(row.media);
    if (id !== `audio-${index}` || playlist !== `${id}.m3u8` || media !== `${id}.m4a` || typeof row.isDefault !== 'boolean') throw new Error('Некорректная аудиодорожка.');
    return { id, label: text(row.label), language: language(row.language), isDefault: row.isDefault, playlist, media };
  });
  const subtitles = root.subtitles.map((value, index) => {
    const row = object(value);
    const id = trackId(row.id, 'subtitle');
    const asset = assetName(row.asset);
    if (id !== `subtitle-${index}` || asset !== `${id}.vtt` || typeof row.isDefault !== 'boolean') throw new Error('Некорректная дорожка субтитров.');
    return { id, label: text(row.label), language: language(row.language), isDefault: row.isDefault, asset };
  });
  if (!audioTracks.length || audioTracks.length > MAX_PACKAGE_AUDIO_TRACKS || subtitles.length > MAX_PACKAGE_SUBTITLE_TRACKS) throw new Error('Некорректное количество медиадорожек.');
  if (audioTracks.filter((item) => item.isDefault).length > 1 || subtitles.filter((item) => item.isDefault).length > 1) throw new Error('У медиапакета несколько дорожек по умолчанию.');
  const referenced = [video.playlist, video.media, ...audioTracks.flatMap((item) => [item.playlist, item.media]), ...subtitles.map((item) => item.asset)];
  if (referenced.length !== names.size || referenced.some((name) => !names.has(name))) throw new Error('В медиапакете отсутствует файл дорожки.');
  for (const item of assets) {
    if (item.name.endsWith('.m3u8') && item.size > MAX_PACKAGE_PLAYLIST_BYTES) throw new Error('Плейлист медиапакета слишком большой.');
    if (item.name.endsWith('.vtt') && item.size > MAX_PACKAGE_SUBTITLE_BYTES) throw new Error('Субтитры медиапакета слишком большие.');
  }
  return { version: 1, assets, video, audioTracks, subtitles };
}

export function packageAsset(manifest: StreamPackage, name: string) {
  return manifest.assets.find((item) => item.name === name) ?? null;
}

function quoted(value: string) {
  return value.replace(/["\r\n]/g, '');
}

export function hlsMasterPlaylist(mediaId: string, manifest: StreamPackage) {
  const prefix = `/api/hls/${encodeURIComponent(mediaId)}`;
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7'];
  manifest.audioTracks.forEach((track, index) => lines.push(
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="${quoted(track.label)}",LANGUAGE="${quoted(track.language)}",DEFAULT=${track.isDefault || (!manifest.audioTracks.some((item) => item.isDefault) && index === 0) ? 'YES' : 'NO'},AUTOSELECT=YES,URI="${prefix}/${track.playlist}"`,
  ));
  lines.push('#EXT-X-STREAM-INF:BANDWIDTH=8000000,AUDIO="audio"', `${prefix}/${manifest.video.playlist}`);
  return `${lines.join('\n')}\n`;
}

export type HlsRendition = { id: string | null; manifest: StreamPackage; width?: number; height?: number; bandwidth?: number };

/** Builds a master whose lowest rendition is first for a conservative start. */
export function hlsAdaptiveMasterPlaylist(mediaId: string, renditions: HlsRendition[], audio: HlsRendition, selectedId?: string | null) {
  const base = `/api/hls/${encodeURIComponent(mediaId)}`;
  const query = (id: string | null) => id ? `?quality=${encodeURIComponent(id)}` : '';
  const levels = renditions.filter(item => selectedId === undefined || item.id === selectedId).sort((a, b) => (a.height ?? 100000) - (b.height ?? 100000));
  if (!levels.length) throw new Error('Выбранное качество недоступно.');
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7'];
  audio.manifest.audioTracks.forEach((track, index) => lines.push(
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="${quoted(track.label)}",LANGUAGE="${quoted(track.language)}",DEFAULT=${track.isDefault || (!audio.manifest.audioTracks.some(item => item.isDefault) && index === 0) ? 'YES' : 'NO'},AUTOSELECT=YES,URI="${base}/${track.playlist}${query(audio.id)}"`,
  ));
  for (const level of levels) {
    const resolution = level.width && level.height ? `,RESOLUTION=${level.width}x${level.height}` : '';
    const group = audio.manifest.audioTracks.length ? ',AUDIO="audio"' : '';
    lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${level.bandwidth ?? (level.height ? Math.max(500000, level.height * 4000) : 8000000)}${resolution}${group}`, `${base}/${level.manifest.video.playlist}${query(level.id)}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Only package-local asset references are accepted before a stored playlist is served. */
export function rewritePackagePlaylist(source: string, mediaId: string, expectedAsset: string, qualityId?: string | null) {
  if (!source.startsWith('#EXTM3U')) throw new Error('Повреждён HLS-плейлист.');
  const target = `/api/hls/${encodeURIComponent(mediaId)}/${expectedAsset}${qualityId ? `?quality=${encodeURIComponent(qualityId)}` : ''}`;
  return source.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
        if (uri !== expectedAsset) throw new Error('В HLS-плейлисте обнаружена внешняя ссылка.');
        return `URI="${target}"`;
      });
    }
    if (trimmed !== expectedAsset) throw new Error('В HLS-плейлисте обнаружена внешняя ссылка.');
    return target;
  }).join('\n');
}

export function buildStreamPackage(parts: Array<{ name: string; data: Uint8Array }>, tracks: Omit<StreamPackage, 'assets'>) {
  let offset = 0;
  const assets = parts.map((part) => {
    const asset = { name: part.name, offset, size: part.data.byteLength };
    offset += part.data.byteLength;
    return asset;
  });
  const manifest = parseStreamPackage({ ...tracks, assets }, offset);
  return { bytes: new Blob(parts.map((part) => part.data as BlobPart)), manifest };
}
