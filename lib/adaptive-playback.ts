import { restorePlaybackState, type PlaybackSnapshot } from './playback-source';
import { monitorHls, resilientHlsConfig } from './hls-resilience';

export type HlsController = import('hls.js').default;
type AudioTrackListLike = { length: number; [index: number]: { enabled: boolean } | undefined };

function waitForMetadata(video: HTMLVideoElement, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (video.readyState >= 1) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); video.removeEventListener('loadedmetadata', done); video.removeEventListener('error', failed); signal?.removeEventListener('abort', aborted); };
    const done = () => { cleanup(); resolve(); };
    const failed = () => { cleanup(); reject(new Error('Не удалось открыть поток видео.')); };
    const aborted = () => { cleanup(); reject(new DOMException('Переключение отменено.', 'AbortError')); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('Видео слишком долго загружается.')); }, 30000);
    video.addEventListener('loadedmetadata', done, { once: true });
    video.addEventListener('error', failed, { once: true });
    signal?.addEventListener('abort', aborted, { once: true });
  });
}

export async function replaceAdaptiveVideoSource(video: HTMLVideoElement, src: string, state: PlaybackSnapshot, signal?: AbortSignal, onFatal?: (message: string) => void) {
  signal?.throwIfAborted();
  video.pause();
  const nativeSupported = Boolean(video.canPlayType('application/vnd.apple.mpegurl'));
  const useNative = async () => {
    signal?.throwIfAborted();
    video.src = src;
    video.load();
    await waitForMetadata(video, signal);
    return { ...(await restorePlaybackState(video, state, signal)), hls: null as HlsController | null };
  };
  let Hls: typeof import('hls.js').default;
  try {
    ({ default: Hls } = await import('hls.js'));
  } catch (error) {
    signal?.throwIfAborted();
    if (nativeSupported) return useNative();
    throw error;
  }
  signal?.throwIfAborted();
  if (!Hls.isSupported()) {
    if (nativeSupported) return useNative();
    throw new Error('Этот браузер не поддерживает HLS-видео.');
  }
  const hls = new Hls(resilientHlsConfig(Hls));
  const abort = () => hls.destroy();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { cleanup(); reject(new Error('Видео слишком долго загружается.')); }, 30000);
      const cleanup = () => { clearTimeout(timeout); hls.off(Hls.Events.MANIFEST_PARSED, ready); hls.off(Hls.Events.ERROR, failed); signal?.removeEventListener('abort', cancelled); };
      const ready = () => { cleanup(); resolve(); };
      const failed = (_event: string, data: { fatal: boolean }) => { if (data.fatal) { cleanup(); reject(new Error('Не удалось открыть HLS-поток.')); } };
      const cancelled = () => { cleanup(); reject(new DOMException('Переключение отменено.', 'AbortError')); };
      signal?.addEventListener('abort', cancelled, { once: true });
      hls.on(Hls.Events.MANIFEST_PARSED, ready);
      hls.on(Hls.Events.ERROR, failed);
      hls.attachMedia(video);
      hls.loadSource(src);
    });
    await waitForMetadata(video, signal);
    monitorHls(hls, Hls, onFatal);
    return { ...(await restorePlaybackState(video, state, signal)), hls };
  } catch (error) {
    hls.destroy();
    signal?.throwIfAborted();
    // Capability checks cannot guarantee that this particular stream will open.
    if (nativeSupported) return useNative();
    throw error;
  } finally { signal?.removeEventListener('abort', abort); }
}

export function selectAdaptiveAudio(video: HTMLVideoElement, hls: HlsController | null, index: number) {
  if (hls) { if (index >= 0 && index < hls.audioTracks.length) hls.audioTrack = index; return; }
  const tracks = (video as HTMLVideoElement & { audioTracks?: AudioTrackListLike }).audioTracks;
  if (!tracks) return;
  for (let current = 0; current < tracks.length; current += 1) if (tracks[current]) tracks[current]!.enabled = current === index;
}
