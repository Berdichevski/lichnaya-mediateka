export type SeekableVideo = {
  currentTime: number;
  duration: number;
  buffered: { length: number; start(index: number): number; end(index: number): number };
};

export type SeekableHls = { stopLoad(): void; startLoad(startPosition?: number): void } | null;

export function timeIsBuffered(video: Pick<SeekableVideo, 'buffered'>, time: number, tolerance = .35) {
  for (let index = 0; index < video.buffered.length; index += 1) {
    if (time >= video.buffered.start(index) - tolerance && time <= video.buffered.end(index) + tolerance) return true;
  }
  return false;
}

/** Abort an obsolete HLS fragment when seeking outside the current buffer. */
export function seekPlayback(video: SeekableVideo, hls: SeekableHls, requested: number) {
  const duration = Number.isFinite(video.duration) ? Math.max(0, video.duration) : 0;
  const position = Math.max(0, Math.min(duration, requested));
  const buffered = timeIsBuffered(video, position);
  if (hls && !buffered) hls.stopLoad();
  video.currentTime = position;
  if (hls && !buffered) hls.startLoad(position);
  return { position, buffered };
}
