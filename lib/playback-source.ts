export type PlaybackSnapshot = { position: number; playing: boolean; rate: number; volume: number; muted: boolean; tracks: TextTrackMode[] };

export function playbackSnapshot(video: HTMLVideoElement): PlaybackSnapshot {
  return { position: Number.isFinite(video.currentTime) ? video.currentTime : 0, playing: !video.paused && !video.ended, rate: video.playbackRate, volume: video.volume, muted: video.muted, tracks: Array.from(video.textTracks, (track) => track.mode) };
}

export async function restorePlaybackState(video: HTMLVideoElement, state: PlaybackSnapshot, signal?: AbortSignal) {
  video.playbackRate = state.rate;
  video.volume = state.volume;
  video.muted = state.muted;
  const position = Math.max(0, Math.min(state.position, Number.isFinite(video.duration) ? Math.max(0, video.duration - .05) : state.position));
  if (Math.abs(video.currentTime - position) > .05) await mediaEvent(video, 'seeked', () => { video.currentTime = position; }, signal);
  Array.from(video.textTracks).forEach((track, index) => { if (state.tracks[index]) track.mode = state.tracks[index]; });
  signal?.throwIfAborted();
  let playBlocked = false;
  if (state.playing) {
    try { await video.play(); } catch { playBlocked = true; }
  }
  return { playBlocked };
}

function mediaEvent(video: HTMLVideoElement, event: string, start: () => void, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); video.removeEventListener(event, done); video.removeEventListener('error', error); signal?.removeEventListener('abort', abort); };
    const done = () => { cleanup(); resolve(); };
    const error = () => { cleanup(); reject(new Error('Не удалось открыть выбранную версию видео.')); };
    const abort = () => { cleanup(); reject(new DOMException('Переключение отменено.', 'AbortError')); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('Выбранное качество слишком долго загружается.')); }, 30000);
    if (signal?.aborted) { abort(); return; }
    video.addEventListener(event, done, { once: true });
    video.addEventListener('error', error, { once: true });
    signal?.addEventListener('abort', abort, { once: true });
    try { start(); } catch (err) { cleanup(); reject(err); }
  });
}

/** Wait for the new file's timeline before seeking. Never report time zero as progress. */
export async function replaceVideoSource(video: HTMLVideoElement, src: string, options: { state?: PlaybackSnapshot; signal?: AbortSignal } = {}) {
  const state = options.state ?? playbackSnapshot(video);
  await mediaEvent(video, 'loadedmetadata', () => { video.pause(); video.src = src; video.load(); }, options.signal);
  return restorePlaybackState(video, state, options.signal);
}
