import { MAX_CONVERSION_BYTES } from './video-formats';
import {
  hlsAudioArguments,
  hlsVideoArguments,
  isAppleCompatibleMp4,
  isConvertibleTextSubtitle,
  subtitleExtractionArguments,
  videoConversionArguments,
  type VideoProbe,
  type VideoStream,
} from './avi-options';
import { buildStreamPackage, MAX_PACKAGE_AUDIO_TRACKS, MAX_PACKAGE_SUBTITLE_TRACKS, type StreamPackage } from './media-package';
import { conversionCoreModes, MULTI_THREAD_STARTUP_TIMEOUT_MS, SINGLE_THREAD_STARTUP_TIMEOUT_MS } from './video-conversion-mode';
import { VideoWorkerClient } from './video-worker-client';
import { createConversionRecovery, MultiThreadConversionError } from './conversion-recovery';

export type ConversionProgress = { phase: 'loading' | 'converting'; percent: number | null; mode?: string };
export type PreparedMedia = { file: File; streamPackage: StreamPackage | null };
export type PreparedRendition = PreparedMedia & { width: number; height: number; durationSeconds: number; sourceWidth: number; sourceHeight: number };
export class RenditionNotNeeded extends Error {
  constructor(message: string, public readonly sourceWidth: number, public readonly sourceHeight: number, public readonly durationSeconds: number) { super(message); }
}
const CODECS = '/video-codecs/0.12.10-r5/';
const CODEC_REVISION = '5';
type FFmpegInstance = VideoWorkerClient;
type ConverterSession = { engine: FFmpegInstance; multiThread: boolean };
let sharedConverter: ConverterSession | null = null;
const recoverConversion = createConversionRecovery();

let conversionTail: Promise<unknown> = Promise.resolve();
let idleTimer: ReturnType<typeof setTimeout> | undefined;

// Studio and quality uploads share one engine. Never let their mounts/cleanup
// overlap; retire the WASM heap after an idle period between queue items.
function exclusively<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  const result = conversionTail.catch(() => undefined).then(async () => {
    signal.throwIfAborted();
    clearTimeout(idleTimer);
    try { return await work(); }
    finally { idleTimer = setTimeout(() => discardConverter(), 60_000); }
  });
  conversionTail = result.catch(() => undefined);
  return result;
}

function discardConverter(expected?: FFmpegInstance) {
  if (!sharedConverter || expected && sharedConverter.engine !== expected) return;
  sharedConverter.engine.terminate();
  sharedConverter = null;
}

async function clearOutputs(engine: FFmpegInstance) {
  const names = ['/probe.json', '/output.mp4', '/output.json', '/video.m3u8', '/video.mp4'];
  for (let index = 0; index < MAX_PACKAGE_AUDIO_TRACKS; index += 1) names.push(`/audio-${index}.m3u8`, `/audio-${index}.m4a`);
  for (let index = 0; index < MAX_PACKAGE_SUBTITLE_TRACKS; index += 1) names.push(`/subtitle-${index}.vtt`);
  await Promise.all(names.map((name) => engine.deleteFile(name).catch(() => undefined)));
}

function codecURL(asset: string) {
  const url = new URL(`${CODECS}${asset}`, location.origin);
  url.searchParams.set('v', CODEC_REVISION);
  return url.href;
}

async function acquireConverter(signal: AbortSignal, onProgress: (value: ConversionProgress) => void, singleThread = false): Promise<ConverterSession> {
  if (sharedConverter?.engine.loaded && (!singleThread || !sharedConverter.multiThread)) return sharedConverter;
  discardConverter();
  const modes = conversionCoreModes(!singleThread && typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated, typeof SharedArrayBuffer !== 'undefined');
  const startupErrors: string[] = [];

  for (const multiThread of modes) {
    let instance: FFmpegInstance | null = new VideoWorkerClient();
    const abort = () => instance?.terminate();
    signal.addEventListener('abort', abort, { once: true });
    try {
      const mode = multiThread ? 'Многопоточный режим' : 'Однопоточный режим';
      onProgress({ phase: 'loading', percent: null, mode: `${mode} · запуск модуля` });
      const startupLog = ({ message }: { message: string }) => {
        if (message.startsWith('Загрузка обработчика:')) onProgress({ phase: 'loading', percent: null, mode: `${mode} · ${message}` });
      };
      instance.on('log', startupLog);
      const manifestURL = codecURL(multiThread ? 'manifest-mt.json' : 'manifest.json');
      const loadConfig = {
        coreURL: codecURL(multiThread ? 'ffmpeg-core-mt.js' : 'ffmpeg-core.js'),
        classWorkerURL: codecURL('worker.js'),
        wasmManifestURL: manifestURL,
        ...(multiThread ? { workerURL: codecURL('ffmpeg-core-mt.worker.js') } : {}),
      };
      const startupTimeout = multiThread ? MULTI_THREAD_STARTUP_TIMEOUT_MS : SINGLE_THREAD_STARTUP_TIMEOUT_MS;
      await instance.load(loadConfig, { signal, timeout: startupTimeout });
      instance.off('log', startupLog);
      sharedConverter = { engine: instance, multiThread };
      return sharedConverter;
    } catch (error) {
      if (signal.aborted) throw error;
      startupErrors.push(error instanceof Error ? error.message : String(error));
      instance?.terminate();
      instance = null;
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }
  const details = [...new Set(startupErrors.map((message) => message.replace(/\s+/g, ' ').trim()))].filter(Boolean).join(' · ').slice(0, 500);
  console.error('RenFlix video converter startup failed:', startupErrors);
  throw new Error(`Модуль обработки не запустился${startupErrors.length > 1 ? ' ни в многопоточном, ни в однопоточном режиме' : ''}.${details ? ` Причина: ${details}` : ''} Уже загруженные серии сохранены.`);
}

function outputName(name: string) {
  return `${name.replace(/\.[^.]+$/, '').trim() || 'video'}.mp4`;
}

const languageCodes: Record<string, string> = { rus: 'ru', eng: 'en', jpn: 'ja', deu: 'de', ger: 'de', fra: 'fr', fre: 'fr', spa: 'es', ita: 'it', ukr: 'uk' };
const languageNames: Record<string, string> = { ru: 'Русский', en: 'English', ja: '日本語', de: 'Deutsch', fr: 'Français', es: 'Español', it: 'Italiano', uk: 'Українська', und: 'Дорожка' };
function trackLanguage(stream: VideoStream) {
  const raw = stream.tags?.language?.trim().toLowerCase() ?? 'und';
  const normalized = languageCodes[raw] ?? raw;
  return /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(normalized) ? normalized : 'und';
}
function trackLabel(stream: VideoStream, index: number, kind: 'audio' | 'subtitle') {
  const custom = stream.tags?.title?.replace(/[\r\n]+/g, ' ').trim();
  if (custom) return custom.slice(0, 100);
  const language = trackLanguage(stream);
  const base = languageNames[language] ?? language.toUpperCase();
  return kind === 'subtitle' ? `${base} · субтитры` : `${base} · озвучка ${index + 1}`;
}

/** Existing callers that need one ordinary MP4 keep the previous contract. */
export async function prepareCompatibleVideo(file: File, signal: AbortSignal, onProgress: (value: ConversionProgress) => void): Promise<File> {
  return (await prepareWithRecovery(file, signal, onProgress, false, false)).file;
}

/** Studio uploads preserve alternate MKV audio and embedded text subtitles in one HLS package. */
export async function prepareMediaPackage(file: File, signal: AbortSignal, onProgress: (value: ConversionProgress) => void, singleThread = false): Promise<PreparedMedia> {
  return prepareWithRecovery(file, signal, onProgress, true, singleThread);
}

/** Creates one HLS rendition after the original has already been published. */
export async function prepareMediaRendition(file: File, targetHeight: number, signal: AbortSignal, onProgress: (value: ConversionProgress) => void, singleThread = false): Promise<PreparedRendition> {
  return prepareWithRecovery(file, signal, onProgress, true, singleThread, targetHeight) as Promise<PreparedRendition>;
}

function prepareWithRecovery(file: File, signal: AbortSignal, onProgress: (value: ConversionProgress) => void, preserveTracks: boolean, singleThread: boolean, targetHeight?: number) {
  return exclusively(signal, () => recoverConversion(singleThread, signal,
    (single) => prepareVideo(file, signal, onProgress, preserveTracks, single, targetHeight),
    () => onProgress({ phase: 'loading', percent: null, mode: 'Многопоточный режим не ответил. Продолжаем в совместимом режиме' })));
}

async function prepareVideo(file: File, signal: AbortSignal, onProgress: (value: ConversionProgress) => void, preserveTracks: boolean, singleThread = false, targetHeight?: number): Promise<PreparedMedia | PreparedRendition> {
  signal.throwIfAborted();
  onProgress({ phase: 'loading', percent: 0, mode: 'Загрузка модуля проверки' });
  const session = await acquireConverter(signal, onProgress, singleThread);
  const ffmpeg = session.engine;
  const multiThread = session.multiThread;
  let mounted = false;
  let succeeded = false;
  const stop = () => discardConverter(ffmpeg);
  signal.addEventListener('abort', stop, { once: true });
  let progressEnabled = false;
  let duration = 0;
  let progressBase = 0;
  let progressShare = 100;
  let lastPercent = 0;
  const logs: string[] = [];
  const logHandler = ({ message }: { message: string }) => { logs.push(message); if (logs.length > 80) logs.shift(); };
  const progressHandler = ({ time }: { time: number }) => {
    if (!progressEnabled || !duration) return;
    const local = Math.min(1, Math.max(0, time / 1_000_000 / duration));
    lastPercent = Math.max(lastPercent, Math.min(99, Math.floor(progressBase + local * progressShare)));
    onProgress({ phase: 'converting', percent: lastPercent });
  };
  ffmpeg.on('log', logHandler);
  ffmpeg.on('progress', progressHandler);

  try {
    const engine = ffmpeg;
    const threads = multiThread && typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency)
      ? Math.max(2, Math.min(4, navigator.hardwareConcurrency - 1)) : undefined;
    const execute = (args: string[]) => engine.exec(args, multiThread ? 90_000 : 300_000);

    signal.throwIfAborted();
    await clearOutputs(engine);
    await engine.createDir('/input').catch(() => undefined);
    const extension = file.name.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toLowerCase() ?? 'video';
    const inputPath = `/input/source.${extension}`;
    await engine.mount('WORKERFS', { blobs: [{ name: `source.${extension}`, data: file }] }, '/input');
    mounted = true;
    await engine.ffprobe(['-v', 'error', '-show_entries', 'format=duration,format_name:stream=index,codec_type,codec_name,pix_fmt,channels,width,height:stream_tags=language,title:stream_disposition=default,forced', '-of', 'json', inputPath, '-o', '/probe.json']);
    const probe = JSON.parse(await engine.readFile('/probe.json', 'utf8') as string) as VideoProbe;
    const video = probe.streams?.find((stream) => stream.codec_type === 'video');
    if (!video) throw new Error(`В «${file.name}» не найдена видеодорожка.`);
    const audioTracks = (probe.streams?.filter((stream) => stream.codec_type === 'audio') ?? []).slice(0, MAX_PACKAGE_AUDIO_TRACKS);
    const subtitleTracks = (probe.streams?.filter(isConvertibleTextSubtitle) ?? []).slice(0, MAX_PACKAGE_SUBTITLE_TRACKS);
    const audio = audioTracks[0];
    duration = Number(probe.format?.duration) || 0;
    const sourceWidth = Number(video.width) || 0;
    const sourceHeight = Number(video.height) || 0;
    if (targetHeight && sourceHeight <= targetHeight) throw new RenditionNotNeeded(`Исходник уже не выше ${targetHeight}p.`, sourceWidth, sourceHeight, duration);
    const needsPackage = preserveTracks && audioTracks.length > 0 && (Boolean(targetHeight) || audioTracks.length > 1 || subtitleTracks.length > 0);

    if (!needsPackage && isAppleCompatibleMp4(file.name, probe)) {
      onProgress({ phase: 'converting', percent: 100, mode: 'MP4 H.264/AAC совместим с Apple' });
      succeeded = true;
      return { file: new File([file], outputName(file.name), { type: 'video/mp4', lastModified: file.lastModified }), streamPackage: null };
    }
    if (file.size >= MAX_CONVERSION_BYTES) throw new Error(`«${file.name}» требует обработки и слишком большой для браузера. Для файлов от 2 ГБ заранее подготовьте совместимый MP4 либо HLS.`);

    if (needsPackage) {
      const commandCount = 1 + audioTracks.length;
      progressEnabled = true;
      const parts: Array<{ name: string; data: Uint8Array }> = [];
      const binary = async (path: string) => {
        const data = await engine.readFile(path);
        if (typeof data === 'string' || !data.byteLength) throw new Error('Обработка не создала медиадорожку.');
        await engine.deleteFile(path);
        return data;
      };
      const beginStage = (index: number, label: string) => {
        progressBase = index / commandCount * 96;
        progressShare = 96 / commandCount;
        lastPercent = Math.max(lastPercent, Math.floor(progressBase));
        onProgress({ phase: 'converting', percent: lastPercent, mode: label });
      };
      beginStage(0, 'Подготовка видео для Apple и Chrome');
      if (await execute(hlsVideoArguments(inputPath, video, threads, targetHeight)) !== 0) throw new Error('Не удалось подготовить видеодорожку H.264.');
      parts.push({ name: 'video.m3u8', data: await binary('/video.m3u8') }, { name: 'video.mp4', data: await binary('/video.mp4') });
      for (let index = 0; index < audioTracks.length; index += 1) {
        beginStage(index + 1, `Озвучка ${index + 1} из ${audioTracks.length}`);
        if (await execute(hlsAudioArguments(inputPath, audioTracks[index], index, threads)) !== 0) throw new Error(`Не удалось подготовить аудиодорожку ${index + 1}.`);
        parts.push({ name: `audio-${index}.m3u8`, data: await binary(`/audio-${index}.m3u8`) }, { name: `audio-${index}.m4a`, data: await binary(`/audio-${index}.m4a`) });
      }
      const extractedSubtitles: VideoStream[] = [];
      for (let index = 0; index < subtitleTracks.length; index += 1) {
        onProgress({ phase: 'converting', percent: 96 + Math.floor((index + 1) / Math.max(1, subtitleTracks.length) * 3), mode: `Субтитры ${index + 1} из ${subtitleTracks.length}` });
        if (await execute(subtitleExtractionArguments(inputPath, subtitleTracks[index], index)) !== 0) continue;
        try {
          parts.push({ name: `subtitle-${extractedSubtitles.length}.vtt`, data: await binary(`/subtitle-${index}.vtt`) });
          extractedSubtitles.push(subtitleTracks[index]);
        } catch { /* Keep playable audio/video when one embedded subtitle is malformed. */ }
      }
      const preferredAudio = Math.max(0, audioTracks.findIndex((item) => item.disposition?.default === 1));
      const preferredSubtitle = subtitleTracks.findIndex((item) => item.disposition?.default === 1 || item.disposition?.forced === 1);
      const packaged = buildStreamPackage(parts, {
        version: 1,
        video: { playlist: 'video.m3u8', media: 'video.mp4' },
        audioTracks: audioTracks.map((stream, index) => ({ id: `audio-${index}`, label: trackLabel(stream, index, 'audio'), language: trackLanguage(stream), isDefault: index === preferredAudio, playlist: `audio-${index}.m3u8`, media: `audio-${index}.m4a` })),
        subtitles: extractedSubtitles.map((stream, index) => ({ id: `subtitle-${index}`, label: trackLabel(stream, index, 'subtitle'), language: trackLanguage(stream), isDefault: index === preferredSubtitle, asset: `subtitle-${index}.vtt` })),
      });
      onProgress({ phase: 'converting', percent: 100, mode: `${audioTracks.length} озвучки · ${extractedSubtitles.length} субтитров` });
      succeeded = true;
      const outputHeight = targetHeight ?? (Number(video.height) || 0);
      const outputWidth = targetHeight && video.width && video.height ? Math.max(2, Math.round(video.width * targetHeight / video.height / 2) * 2) : Number(video.width) || 0;
      return { file: new File([packaged.bytes], outputName(file.name), { type: 'video/mp4', lastModified: file.lastModified }), streamPackage: packaged.manifest, ...(targetHeight ? { width: outputWidth, height: outputHeight, durationSeconds: duration, sourceWidth, sourceHeight } : {}) };
    }

    onProgress({ phase: 'converting', percent: duration ? 0 : null, mode: multiThread ? 'Многопоточное преобразование' : 'Однопоточное преобразование' });
    progressEnabled = true;
    if (await execute(videoConversionArguments(inputPath, video, audio, threads)) !== 0) throw new Error('Не удалось преобразовать видео в MP4 H.264/AAC. Попробуйте меньший файл или подготовьте совместимый MP4 заранее.');
    signal.throwIfAborted();
    const data = await engine.readFile('/output.mp4');
    if (typeof data === 'string' || !data.byteLength) throw new Error('Преобразование не создало видео.');
    await engine.ffprobe(['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', '/output.mp4', '-o', '/output.json']);
    const output = JSON.parse(await engine.readFile('/output.json', 'utf8') as string) as { format?: { duration?: string } };
    const outputDuration = Number(output?.format?.duration);
    if (!Number.isFinite(outputDuration) || (duration > 0 && outputDuration < duration - Math.max(2, duration * .01))) throw new Error('Видео преобразовалось не полностью. Подготовьте MP4 H.264/AAC заранее и загрузите его.');
    onProgress({ phase: 'converting', percent: 100, mode: multiThread ? 'Готово · многопоточно' : 'Готово' });
    succeeded = true;
    return { file: new File([data], outputName(file.name), { type: 'video/mp4', lastModified: file.lastModified }), streamPackage: null };
  } catch (error) {
    if (signal.aborted) throw new DOMException('Загрузка отменена.', 'AbortError');
    if (multiThread && (progressEnabled || !ffmpeg.loaded)) throw new MultiThreadConversionError(error);
    if (/memory|out of bounds|allocation/i.test(String(error) + logs.join('\n'))) throw new Error('Для обработки не хватило памяти браузера. Попробуйте файл меньше 2 ГБ или подготовьте совместимое видео заранее.');
    throw error instanceof Error ? error : new Error('Не удалось подготовить совместимое видео.');
  } finally {
    signal.removeEventListener('abort', stop);
    ffmpeg.off('log', logHandler);
    ffmpeg.off('progress', progressHandler);
    if (mounted) await ffmpeg.unmount('/input').catch(() => undefined);
    await clearOutputs(ffmpeg).catch(() => undefined);
    if (!succeeded) discardConverter(ffmpeg);
  }
}
