type Log = { type: string; message: string };
type Progress = { progress: number; time: number };
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; timeout: number; type: string; lastTime: number };
type LoadConfig = { classWorkerURL: string; coreURL: string; wasmManifestURL: string; workerURL?: string };

/** FFmpeg RPC with bounded waits and fatal-worker error propagation. */
export class VideoWorkerClient {
  loaded = false;
  private worker: Worker | null = null;
  private sequence = 0;
  private pending = new Map<number, Pending>();
  private blobs: string[] = [];
  private logs = new Set<(value: Log) => void>();
  private progress = new Set<(value: Progress) => void>();

  on(event: 'log', listener: (value: Log) => void): void;
  on(event: 'progress', listener: (value: Progress) => void): void;
  on(event: string, listener: ((value: Log) => void) | ((value: Progress) => void)) {
    if (event === 'log') this.logs.add(listener as (value: Log) => void);
    else this.progress.add(listener as (value: Progress) => void);
  }
  off(event: 'log', listener: (value: Log) => void): void;
  off(event: 'progress', listener: (value: Progress) => void): void;
  off(event: string, listener: ((value: Log) => void) | ((value: Progress) => void)) {
    if (event === 'log') this.logs.delete(listener as (value: Log) => void);
    else this.progress.delete(listener as (value: Progress) => void);
  }

  private blob(source: string) {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    this.blobs.push(url);
    return url;
  }
  private fail(error: Error) {
    this.loaded = false;
    this.worker?.terminate();
    this.worker = null;
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error); }
    this.pending.clear();
    for (const url of this.blobs) URL.revokeObjectURL(url);
    this.blobs = [];
  }
  terminate() { this.fail(new Error('Обработчик остановлен. Повторите незавершённую загрузку.')); }

  private arm(request: Pending) {
    clearTimeout(request.timer);
    request.timer = setTimeout(() => this.fail(new Error('Обработчик перестал отвечать. Готовые серии сохранены; повторите незавершённый файл.')), request.timeout);
  }
  private receive = ({ data: message }: MessageEvent) => {
    // Repeated log lines are not evidence that encoding advances. Only a new
    // encoded timestamp extends the deadline; other RPCs keep fixed deadlines.
    if (message.type === 'LOG' || message.type === 'PROGRESS') {
      const time = message.type === 'PROGRESS' ? Number(message.data?.time) : NaN;
      for (const request of this.pending.values()) if (request.type === 'EXEC' && Number.isFinite(time) && time > request.lastTime) {
        request.lastTime = time; this.arm(request);
      }
      if (message.type === 'LOG') this.logs.forEach((fn) => fn(message.data));
      else this.progress.forEach((fn) => fn(message.data));
      return;
    }
    if (message.type === 'BOOT_ERROR') { this.fail(new Error(`Не удалось загрузить код обработчика: ${message.data}`)); return; }
    const request = this.pending.get(message.id);
    if (!request) return;
    clearTimeout(request.timer);
    this.pending.delete(message.id);
    if (message.type === 'ERROR') request.reject(new Error(String(message.data)));
    else request.resolve(message.data);
  };

  private request<T>(type: string, data: unknown, timeout = 30_000, id = ++this.sequence): Promise<T> {
    if (!this.worker) return Promise.reject(new Error('Обработчик не запущен. Повторите попытку.'));
    return new Promise<T>((resolve, reject) => {
      const request: Pending = { resolve: resolve as (value: unknown) => void, reject, timeout, type, lastTime: 0, timer: undefined as unknown as ReturnType<typeof setTimeout> };
      this.pending.set(id, request);
      this.arm(request);
      if (type === 'READY') return;
      try { this.worker!.postMessage({ id, type, data }); }
      catch (error) { this.fail(error instanceof Error ? error : new Error(String(error))); }
    });
  }

  async load(config: LoadConfig, { signal, timeout }: { signal: AbortSignal; timeout: number }) {
    signal.throwIfAborted();
    const abort = () => this.fail(new DOMException('Обработка отменена.', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    try {
      let workerURL = config.workerURL;
      if (workerURL) {
        const response = await fetch(workerURL, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
        if (!response.ok) throw new Error(`Не удалось загрузить потоки обработки (HTTP ${response.status}).`);
        // Pthread workers need the same policy as their parent too. Retain this
        // small script blob until termination: threads may start during exec.
        workerURL = this.blob(await response.text());
      }
      // Hosted static assets do not reliably carry COEP. A tiny blob entry
      // inherits the page's policy; the real module and WASM stay same-origin.
      const bootstrap = `self.addEventListener('unhandledrejection', e => { e.preventDefault(); self.postMessage({type:'BOOT_ERROR',data:String(e.reason)}); }); import(${JSON.stringify(config.classWorkerURL)}).then(() => self.postMessage({id:0,type:'READY'})).catch(e => self.postMessage({type:'BOOT_ERROR',data:String(e)}));`;
      this.worker = new Worker(this.blob(bootstrap), { type: 'module', name: 'renflix-video' });
      this.worker.onmessage = this.receive;
      this.worker.onerror = (event) => { event.preventDefault(); this.fail(new Error(`Ошибка запуска обработчика: ${event.message || 'браузер заблокировал фоновый модуль'}`)); };
      this.worker.onmessageerror = () => this.fail(new Error('Нарушена связь с обработчиком. Повторите попытку.'));
      await this.request('READY', null, 30_000, 0);
      await this.request('LOAD', { ...config, workerURL }, timeout);
      signal.throwIfAborted();
      this.loaded = true;
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally { signal.removeEventListener('abort', abort); }
  }

  exec(args: string[], inactivityTimeout = 300_000) { return this.request<number>('EXEC', { args }, inactivityTimeout); }
  ffprobe(args: string[]) { return this.request<number>('FFPROBE', { args }, 60_000); }
  readFile(path: string, encoding = 'binary') { return this.request<Uint8Array<ArrayBuffer> | string>('READ_FILE', { path, encoding }); }
  deleteFile(path: string) { return this.request<boolean>('DELETE_FILE', { path }); }
  createDir(path: string) { return this.request<boolean>('CREATE_DIR', { path }); }
  mount(fsType: string, options: { blobs: Array<{ name: string; data: File }> }, mountPoint: string) { return this.request<boolean>('MOUNT', { fsType, options, mountPoint }); }
  unmount(mountPoint: string) { return this.request<boolean>('UNMOUNT', { mountPoint }); }
}
