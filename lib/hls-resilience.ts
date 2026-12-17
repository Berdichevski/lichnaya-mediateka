import type Hls from 'hls.js';
import type { FragmentLoaderContext, HlsConfig, Loader, LoaderCallbacks, LoaderConfiguration } from 'hls.js';

export const FRAGMENT_IDLE_MS = 15000;
export const BUFFER_BYTES = 48 * 1024 * 1024;

/** The byte budget is approximate: MSE also retains decoder and in-flight data. */
export function bufferWindow(bitrate: number, bytes = BUFFER_BYTES) {
  const seconds = bitrate > 0 ? Math.max(6, bytes * 8 / bitrate) : 75;
  return { maxBufferLength: Math.min(75, seconds), maxMaxBufferLength: Math.min(90, seconds) };
}

// Inspect loaded bytes rather than onProgress: XHR updates stats even when it
// does not deliver progressive payload callbacks. HLS owns the retry budget.
export function idleAwareFragmentLoader(Base: HlsConfig['loader']) {
  return class implements Loader<FragmentLoaderContext> {
    private inner: Loader<FragmentLoaderContext>;
    private timer: ReturnType<typeof setInterval> | undefined;
    private settled = false;
    constructor(config: HlsConfig) { this.inner = new Base(config) as Loader<FragmentLoaderContext>; }
    get context() { return this.inner.context; }
    get stats() { return this.inner.stats; }
    getCacheAge = () => this.inner.getCacheAge?.() ?? null;
    getResponseHeader = (name: string) => this.inner.getResponseHeader?.(name) ?? null;
    private clear() { clearInterval(this.timer); this.timer = undefined; }
    abort() { this.clear(); this.inner.abort(); }
    destroy() { this.clear(); this.settled = true; this.inner.destroy(); }
    load(context: FragmentLoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<FragmentLoaderContext>) {
      this.clear(); this.settled = false;
      let lastBytes = 0; let lastProgress = Date.now();
      const finish = () => { if (this.settled) return false; this.settled = true; this.clear(); return true; };
      this.timer = setInterval(() => {
        if (this.stats.loaded !== lastBytes) { lastBytes = this.stats.loaded; lastProgress = Date.now(); }
        else if (Date.now() - lastProgress >= FRAGMENT_IDLE_MS && finish()) {
          this.inner.abort();
          callbacks.onTimeout(this.stats, context, null);
        }
      }, 1000);
      this.inner.load(context, config, {
        ...callbacks,
        onSuccess: (...args) => { if (finish()) callbacks.onSuccess(...args); },
        onError: (...args) => { if (finish()) callbacks.onError(...args); },
        onTimeout: (...args) => { if (finish()) callbacks.onTimeout(...args); },
        onAbort: (...args) => { if (finish()) callbacks.onAbort?.(...args); },
      });
    }
  };
}

export function resilientHlsConfig(HlsClass: typeof Hls): Partial<HlsConfig> {
  return {
    enableWorker: true, backBufferLength: 10, maxBufferSize: BUFFER_BYTES,
    ...bufferWindow(0), startLevel: 0, abrEwmaDefaultEstimate: 500000,
    fLoader: idleAwareFragmentLoader(HlsClass.DefaultConfig.loader),
    fragLoadPolicy: { default: {
      maxTimeToFirstByteMs: 10000, maxLoadTimeMs: 60000,
      timeoutRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 4000 },
      errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
    } },
  };
}

export function monitorHls(hls: Hls, HlsClass: typeof Hls, onFatal?: (message: string) => void) {
  hls.on(HlsClass.Events.LEVEL_SWITCHED, (_event, data) => {
    const level = hls.levels[data.level];
    Object.assign(hls.config, bufferWindow(level?.maxBitrate || level?.bitrate || 0));
  });
  hls.on(HlsClass.Events.ERROR, (_event, data) => {
    if (data.fatal) {
      // HLS has already exhausted its bounded retry policy. Do not restart it
      // indefinitely: show a retry action that retains position and tracks.
      hls.stopLoad();
      onFatal?.('Не удалось подгрузить видео после нескольких попыток. Проверьте соединение и повторите загрузку.');
    } else if (data.details === HlsClass.ErrorDetails.FRAG_LOAD_TIMEOUT || data.details === HlsClass.ErrorDetails.FRAG_LOAD_ERROR) {
      if (hls.autoLevelEnabled && hls.levels.length > 1) hls.nextAutoLevel = Math.max(0, (data.frag?.level ?? hls.loadLevel) - 1);
    }
  });
}
