export type VideoStream = {
  index?: number;
  codec_type: string;
  codec_name: string;
  pix_fmt?: string;
  channels?: number;
  width?: number;
  height?: number;
  tags?: { language?: string; title?: string };
  disposition?: { default?: number; forced?: number };
};
export type VideoProbe = { format?: { duration?: string; format_name?: string }; streams?: VideoStream[] };

// The WASM core preloads 32 pthread workers. Decoder, filters and encoder
// otherwise EACH auto-size from hardwareConcurrency and exhaust that pool.
// Newly spawned workers cannot initialize while the synchronous encode waits.
const inputThreadArguments = (threads?: number) => threads && threads > 0
  ? ['-threads', '2', '-filter_threads', '1', '-filter_complex_threads', '1'] : [];
const threadArguments = (threads?: number) => threads && threads > 0
  ? ['-threads', String(Math.max(1, Math.min(4, Math.floor(threads))))] : [];

export function isAppleCompatibleMp4(fileName: string, probe: VideoProbe) {
  const video = probe.streams?.find((stream) => stream.codec_type === 'video');
  const audio = probe.streams?.find((stream) => stream.codec_type === 'audio');
  const mp4Container = /\.(mp4|m4v)$/i.test(fileName) && /(?:^|,)mp4(?:,|$)|mov,mp4/.test(probe.format?.format_name ?? '');
  return Boolean(mp4Container && video?.codec_name === 'h264' && video.pix_fmt === 'yuv420p' && (!audio || audio.codec_name === 'aac' && (!audio.channels || audio.channels <= 2)));
}

export function videoConversionArguments(inputPath: string, video: VideoStream, audio?: VideoStream, threads?: number) {
  const copyVideo = video.codec_name === 'h264' && video.pix_fmt === 'yuv420p';
  const copyAudio = audio?.codec_name === 'aac' && (!audio.channels || audio.channels <= 2);
  return ['-fflags', '+genpts', ...inputThreadArguments(threads), '-i', inputPath, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
    ...threadArguments(threads),
    ...(copyVideo ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2']),
    ...(copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '160k', '-ac', '2']),
    '-movflags', '+faststart', '-max_muxing_queue_size', '1024', '/output.mp4'];
}

/** Kept for the conversion regression test and older callers. */
export function aviConversionArguments(video: VideoStream, audio?: VideoStream, threads?: number) {
  return videoConversionArguments('/input/video.avi', video, audio, threads);
}

export function hlsVideoArguments(inputPath: string, video: VideoStream, threads?: number, targetHeight?: number) {
  const copyVideo = !targetHeight && video.codec_name === 'h264' && video.pix_fmt === 'yuv420p';
  const scale = targetHeight ? `scale=-2:min(ih\\,${Math.floor(targetHeight)})` : 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  return ['-fflags', '+genpts', ...inputThreadArguments(threads), '-i', inputPath, '-map', `0:${video.index ?? 0}`, '-an', '-sn', '-dn',
    ...threadArguments(threads),
    ...(copyVideo ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', targetHeight && targetHeight <= 360 ? '25' : '23', '-pix_fmt', 'yuv420p', '-vf', scale, '-force_key_frames', 'expr:gte(t,n_forced*6)']),
    '-max_muxing_queue_size', '1024', '-f', 'hls', '-hls_time', '6', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_flags', 'single_file+independent_segments', '-hls_segment_filename', '/video.mp4', '/video.m3u8'];
}

export function hlsAudioArguments(inputPath: string, audio: VideoStream, outputIndex: number, threads?: number) {
  const copyAudio = audio.codec_name === 'aac' && (!audio.channels || audio.channels <= 2);
  const base = `/audio-${outputIndex}`;
  return ['-fflags', '+genpts', ...inputThreadArguments(threads), '-i', inputPath, '-map', `0:${audio.index ?? outputIndex + 1}`, '-vn', '-sn', '-dn',
    ...threadArguments(threads), ...(copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '160k', '-ac', '2']),
    '-f', 'hls', '-hls_time', '6', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_flags', 'single_file+independent_segments', '-hls_segment_filename', `${base}.m4a`, `${base}.m3u8`];
}

export function subtitleExtractionArguments(inputPath: string, subtitle: VideoStream, outputIndex: number) {
  return ['-i', inputPath, '-map', `0:${subtitle.index ?? outputIndex + 1}`, '-vn', '-an', '-dn', '-c:s', 'webvtt', `/subtitle-${outputIndex}.vtt`];
}

export function isConvertibleTextSubtitle(stream: VideoStream) {
  return stream.codec_type === 'subtitle' && ['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text'].includes(stream.codec_name.toLowerCase());
}
