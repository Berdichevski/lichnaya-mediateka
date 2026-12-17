'use client';

import NativeSelect from '@/app/components/native-select';
import Link from 'next/link';

import { useCallback, useEffect, useRef, useState } from 'react';
import { bufferedPercentages } from '@/lib/video-ranges';
import { playbackSnapshot, replaceVideoSource } from '@/lib/playback-source';
import PlaybackIcon from '@/app/components/playback-icon';
import { completeAndOpenNext, shouldOfferNextEpisode } from '@/lib/next-episode';
import type { WatchPayload } from '@/lib/watch-types';
import { useFullscreenControls } from './use-fullscreen-controls';
import { replaceAdaptiveVideoSource, selectAdaptiveAudio, type HlsController } from '@/lib/adaptive-playback';
import { applyCaptionSelection, episodeTrackSelection } from '@/lib/track-preferences';
import { seekPlayback, timeIsBuffered } from '@/lib/playback-seeking';

function formatTime(value: number) {
  if (!Number.isFinite(value)) return '00:00';
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(Math.floor(value % 60)).padStart(2, '0')}`;
}

function playbackUrl(playback: WatchPayload, quality = 'original') {
  if (playback.adaptive && quality !== 'original') return `/api/hls/${encodeURIComponent(playback.mediaId)}/master.m3u8${quality === 'auto' ? '' : `?quality=${encodeURIComponent(quality)}`}`;
  return `/api/media/${encodeURIComponent(playback.mediaId)}?stream=1${quality === 'original' ? '' : `&quality=${encodeURIComponent(quality)}`}`;
}

function defaultCaption(playback: WatchPayload) {
  const index = playback.subtitles.findIndex((item) => item.isDefault);
  return index >= 0 ? String(index) : 'off';
}

function defaultAudio(playback: WatchPayload) {
  return playback.audioTracks.find((item) => item.isDefault)?.id ?? playback.audioTracks[0]?.id ?? '';
}

export default function VideoPlayer(initialPlayback: WatchPayload) {
  const videoRef = useRef<HTMLVideoElement>(null);
  // Source changes are applied imperatively so the same <video> element stays
  // fullscreen. Keep the JSX source stable: changing it after setPlayback
  // would make React reload the freshly started episode and pause it again.
  const [initialSource] = useState(() => initialPlayback.adaptive ? undefined : playbackUrl(initialPlayback));
  const hlsRef = useRef<HlsController | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const controlsVisible = useFullscreenControls(frameRef);
  const lastSaved = useRef(0);
  const savingProgress = useRef(false);
  const progressSave = useRef<Promise<void> | null>(null);
  const openingNextRef = useRef(false);
  const switching = useRef(false);
  const switchController = useRef<AbortController | null>(null);
  const audioSelectionTimer = useRef<number | null>(null);
  const tapTimer = useRef<number | null>(null);
  const lastTap = useRef<{ at: number; direction: -1 | 1 } | null>(null);
  const seekFeedbackTimer = useRef<number | null>(null);
  const seekRequestTimer = useRef<number | null>(null);
  const pendingSeekTarget = useRef<number | null>(null);
  const sliderSeeking = useRef(false);
  const [playback, setPlayback] = useState(initialPlayback);
  const { mediaId, media, nextEpisode, subtitles, audioTracks, qualities } = playback;
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [speed, setSpeed] = useState(1);
  const [showResume, setShowResume] = useState(false);
  const [resumeSeconds, setResumeSeconds] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [buffering, setBuffering] = useState(false);
  const [buffered, setBuffered] = useState<Array<{ start: number; width: number }>>([]);
  const [quality, setQuality] = useState(initialPlayback.adaptive ? 'auto' : 'original');
  const [changingQuality, setChangingQuality] = useState(false);
  const [openingNext, setOpeningNext] = useState(false);
  const [originalHeight, setOriginalHeight] = useState<number | null>(null);
  const [caption, setCaption] = useState(defaultCaption(initialPlayback));
  const [audioTrack, setAudioTrack] = useState(defaultAudio(initialPlayback));
  const [seekFeedback, setSeekFeedback] = useState<{ direction: -1 | 1; key: number } | null>(null);
  const sourceUrl = (id: string) => playbackUrl(playback, id);
  const episodeContext = media?.titleKind === 'series'
    ? [media.titleName, `Сезон ${media.seasonNumber ?? 1}`, media.episodeNumber == null ? null : `Серия ${media.episodeNumber}`].filter(Boolean).join(' · ')
    : 'Фильм';
  const updateBuffered = (video: HTMLVideoElement) => setBuffered(bufferedPercentages(video.buffered, video.duration));

  const applyAudioTrack = (targetPlayback: WatchPayload, id: string) => {
    const video = videoRef.current;
    const index = targetPlayback.audioTracks.findIndex((item) => item.id === id);
    if (!video || index < 0) return;
    if (audioSelectionTimer.current) window.clearTimeout(audioSelectionTimer.current);
    const hls = hlsRef.current;
    selectAdaptiveAudio(video, hls, index);
    audioSelectionTimer.current = window.setTimeout(() => {
      if (videoRef.current && hlsRef.current === hls) selectAdaptiveAudio(videoRef.current, hls, index);
    }, 250);
  };

  const loadPlaybackSource = async (video: HTMLVideoElement, nextPlayback: WatchPayload, state: ReturnType<typeof playbackSnapshot>, signal?: AbortSignal, selectedQuality?: string) => {
    hlsRef.current?.destroy();
    hlsRef.current = null;
    const requestedQuality = selectedQuality ?? (nextPlayback.adaptive ? 'auto' : 'original');
    if (nextPlayback.adaptive && requestedQuality !== 'original') {
      const result = await replaceAdaptiveVideoSource(video, playbackUrl(nextPlayback, requestedQuality), state, signal, (message) => { setBuffering(false); setError(message); });
      hlsRef.current = result.hls;
      return result;
    }
    return replaceVideoSource(video, playbackUrl(nextPlayback, requestedQuality), { state, signal });
  };

  const recordPlay = (playedMediaId = mediaId) => {
    if (!media || switching.current) return;
    void fetch('/api/activity', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ surface: 'watch', event: 'play', mediaId: playedMediaId }) }).catch(() => undefined);
  };

  const saveProgress = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !media || switching.current || openingNextRef.current || savingProgress.current || video.currentTime < 1 || !Number.isFinite(video.duration)) return;
    if (Math.abs(video.currentTime - lastSaved.current) < 3 && !video.ended) return;
    const position = video.currentTime;
    savingProgress.current = true;
    const request = (async () => {
      try {
        const response = await fetch('/api/progress', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mediaId, positionSeconds: position, durationSeconds: video.duration }) });
        if (response.ok) lastSaved.current = position;
      } catch { /* Retry on the next timeupdate instead of pretending it was saved. */ }
      finally { savingProgress.current = false; }
    })();
    progressSave.current = request;
    try { await request; }
    finally { if (progressSave.current === request) progressSave.current = null; }
  }, [media, mediaId]);

  const switchEpisode = async (path: string, nextPlayback: WatchPayload) => {
    const video = videoRef.current;
    if (!video) throw new Error('Плеер недоступен.');
    const previousState = playbackSnapshot(video);
    const nextTracks = episodeTrackSelection(audioTracks, subtitles, audioTrack, caption, nextPlayback.audioTracks, nextPlayback.subtitles);
    // The explicit next-episode action always starts the new episode, even if
    // the old one was paused at the credits or has already ended.
    const nextState = { ...previousState, position: 0, playing: true, tracks: [] };
    const controller = new AbortController();
    switchController.current = controller;
    switching.current = true; setBuffering(true); setBuffered([]); setError(''); setShowResume(false);
    let startedNextEpisode = false;
    try {
      const result = await loadPlaybackSource(video, nextPlayback, nextState, controller.signal);
      window.history.pushState(window.history.state, '', path);
      setPlayback(nextPlayback);
      lastSaved.current = 0;
      setQuality(nextPlayback.adaptive ? 'auto' : 'original'); setCurrent(0); setDuration(video.duration); setBuffered([]); setOriginalHeight(video.videoHeight || null);
      const nextCaption = nextTracks.caption;
      const nextAudio = nextTracks.audioId;
      setCaption(nextCaption); setAudioTrack(nextAudio); setPlaying(!video.paused); setBuffering(false);
      if (nextAudio) applyAudioTrack(nextPlayback, nextAudio);
      openingNextRef.current = false; setOpeningNext(false);
      if (result.playBlocked) setNotice('Следующая серия открыта. Нажмите воспроизведение, чтобы продолжить.');
      else startedNextEpisode = !video.paused;
    } catch (error) {
      if (!controller.signal.aborted) await loadPlaybackSource(video, playback, previousState, controller.signal).catch(() => undefined);
      throw error;
    } finally {
      switching.current = false;
      switchController.current = null;
    }
    if (startedNextEpisode) recordPlay(nextPlayback.mediaId);
  };

  const openNextEpisode = async () => {
    const video = videoRef.current;
    if (!video || !nextEpisode || openingNextRef.current || !Number.isFinite(video.duration)) return;
    openingNextRef.current = true; setOpeningNext(true); setNotice('');
    try {
      const response = await fetch(`/api/watch/${encodeURIComponent(nextEpisode.id)}`, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('Не удалось загрузить следующую серию.');
      const nextPlayback = await response.json() as WatchPayload;
      await progressSave.current;
      await completeAndOpenNext(mediaId, nextEpisode.id, video.duration, async (progress) => {
        const response = await fetch('/api/progress', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(progress) });
        return response.ok;
      }, (path) => switchEpisode(path, nextPlayback));
    } catch {
      openingNextRef.current = false; setOpeningNext(false);
      setNotice('Не удалось открыть следующую серию. Проверьте соединение и попробуйте ещё раз.');
    }
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video || switching.current) return;
    if (video.paused) { setNotice(''); void video.play().catch(() => setNotice('Нажмите воспроизведение ещё раз или выберите другое качество.')); }
    else video.pause();
  };
  const retryPlayback = async () => {
    const video = videoRef.current;
    if (!video || switching.current) return;
    const state = { ...playbackSnapshot(video), playing: true };
    const controller = new AbortController();
    switchController.current = controller;
    switching.current = true; setError(''); setBuffering(true);
    try {
      const result = await loadPlaybackSource(video, playback, state, controller.signal, quality);
      applyAudioTrack(playback, audioTrack);
      applyCaptionSelection(video, caption);
      if (result.playBlocked) setNotice('Нажмите воспроизведение, чтобы продолжить.');
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Не удалось загрузить видео.');
    } finally {
      switching.current = false; switchController.current = null;
      if (!controller.signal.aborted) { setBuffering(false); setPlaying(!video.paused); }
    }
  };
  const showSeekFeedback = (direction: -1 | 1) => {
    if (seekFeedbackTimer.current) window.clearTimeout(seekFeedbackTimer.current);
    setSeekFeedback({ direction, key: Date.now() });
    seekFeedbackTimer.current = window.setTimeout(() => setSeekFeedback(null), 650);
  };
  const seekTo = (position: number, direction?: -1 | 1) => {
    const video = videoRef.current;
    if (!video || switching.current || !Number.isFinite(video.duration)) return;
    if (seekRequestTimer.current) window.clearTimeout(seekRequestTimer.current);
    seekRequestTimer.current = null;
    pendingSeekTarget.current = null;
    const result = seekPlayback(video, hlsRef.current, position);
    setCurrent(result.position);
    setBuffering(!result.buffered && result.position < video.duration);
    setShowResume(false);
    if (direction) showSeekFeedback(direction);
  };
  const scheduleSeek = (position: number, direction?: -1 | 1) => {
    const video = videoRef.current;
    if (!video || switching.current || !Number.isFinite(video.duration)) return;
    const target = Math.min(Math.max(position, 0), Math.max(0, video.duration - 0.05));
    pendingSeekTarget.current = target;
    setCurrent(target);
    setShowResume(false);
    if (direction) showSeekFeedback(direction);
    if (seekRequestTimer.current) window.clearTimeout(seekRequestTimer.current);
    seekRequestTimer.current = window.setTimeout(() => {
      const pending = pendingSeekTarget.current;
      seekRequestTimer.current = null;
      pendingSeekTarget.current = null;
      if (pending !== null) seekTo(pending);
    }, 280);
  };
  const skip = (seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    scheduleSeek((pendingSeekTarget.current ?? video.currentTime) + seconds, seconds < 0 ? -1 : 1);
  };
  const handleVideoTap = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (switching.current || changingQuality) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const direction: -1 | 1 = event.clientX < bounds.left + bounds.width / 2 ? -1 : 1;
    const now = performance.now();
    const previous = lastTap.current;
    if (previous && previous.direction === direction && now - previous.at <= 320) {
      if (tapTimer.current) window.clearTimeout(tapTimer.current);
      tapTimer.current = null; lastTap.current = null;
      skip(direction * 10);
      return;
    }
    if (tapTimer.current) window.clearTimeout(tapTimer.current);
    lastTap.current = { at: now, direction };
    tapTimer.current = window.setTimeout(() => {
      tapTimer.current = null; lastTap.current = null;
      togglePlay();
    }, 320);
  };
  const setPseudoFullscreen = (enabled: boolean) => {
    const frame = frameRef.current;
    if (!frame) return;
    frame.classList.toggle('player-pseudo-fullscreen', enabled);
    frame.dispatchEvent(new Event('renflix:fullscreenchange'));
  };
  const toggleFullscreen = async () => {
    const frame = frameRef.current;
    const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!frame) return;
    if (frame.classList.contains('player-pseudo-fullscreen')) {
      setPseudoFullscreen(false);
      return;
    }
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return;
    }
    const fallback = () => {
      if (video?.webkitEnterFullscreen) video.webkitEnterFullscreen();
      else setPseudoFullscreen(true);
    };
    try {
      if (frame.requestFullscreen) await frame.requestFullscreen({ navigationUI: 'hide' });
      else fallback();
    } catch { fallback(); }
  };
  const togglePip = async () => {
    const video = videoRef.current as (HTMLVideoElement & { webkitSetPresentationMode?: (mode: string) => void }) | null;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (document.pictureInPictureEnabled && video.requestPictureInPicture) await video.requestPictureInPicture();
      else if (video.webkitSetPresentationMode) video.webkitSetPresentationMode('picture-in-picture');
      else setNotice('Этот браузер не поддерживает «картинку в картинке».');
    } catch { setNotice('Сначала запустите видео, затем включите «картинку в картинке».'); }
  };

  async function changeQuality(next: string) {
    const video = videoRef.current;
    const allowed = next === 'auto' && playback.adaptive || next === 'original' && !playback.originalAdaptive || qualities.some((item) => item.id === next && (!playback.adaptive || item.adaptive));
    if (!video || next === quality || switching.current || !allowed) return;
    const state = playbackSnapshot(video);
    const previous = quality;
    void saveProgress();
    switching.current = true;
    setChangingQuality(true); setBuffering(true); setBuffered([]); setError(''); setNotice(''); setShowResume(false);
    const controller = new AbortController();
    switchController.current = controller;
    setQuality(next);
    try {
      hlsRef.current?.destroy(); hlsRef.current = null;
      const result = playback.adaptive && next !== 'original'
        ? await loadPlaybackSource(video, playback, state, controller.signal, next)
        : await replaceVideoSource(video, sourceUrl(next), { state, signal: controller.signal });
      if (audioTrack) applyAudioTrack(playback, audioTrack);
      applyCaptionSelection(video, caption);
      if (result.playBlocked) setNotice('Качество переключено. Нажмите воспроизведение, чтобы продолжить.');
    } catch (err) {
      if (controller.signal.aborted) return;
      setQuality(previous);
      setNotice(`${err instanceof Error ? err.message : 'Качество недоступно.'} Возвращено предыдущее качество.`);
      try {
        if (playback.adaptive && previous !== 'original') await loadPlaybackSource(video, playback, state, controller.signal, previous);
        else await replaceVideoSource(video, sourceUrl(previous), { state, signal: controller.signal });
        if (audioTrack) applyAudioTrack(playback, audioTrack);
        applyCaptionSelection(video, caption);
      }
      catch { if (!controller.signal.aborted) setError('Не удалось подгрузить видео. Проверьте соединение и обновите страницу.'); }
    } finally {
      switching.current = false;
      switchController.current = null;
      if (!controller.signal.aborted) { setChangingQuality(false); setBuffering(false); setCurrent(video.currentTime); setPlaying(!video.paused); updateBuffered(video); }
    }
  }

  useEffect(() => {
    if (!initialPlayback.adaptive || !videoRef.current) return () => undefined;
    const video = videoRef.current;
    const controller = new AbortController();
    switching.current = true; setBuffering(true);
    void loadPlaybackSource(video, initialPlayback, playbackSnapshot(video), controller.signal).then(() => {
      const selected = defaultAudio(initialPlayback);
      if (selected) applyAudioTrack(initialPlayback, selected);
      setDuration(video.duration); setOriginalHeight(video.videoHeight || null); updateBuffered(video); setBuffering(false);
    }).catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Не удалось открыть видео.'); }).finally(() => { switching.current = false; });
    return () => { controller.abort(); hlsRef.current?.destroy(); hlsRef.current = null; };
    // Initial adaptive attachment only; episode changes are handled in-place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => {
    switchController.current?.abort(); hlsRef.current?.destroy();
    if (audioSelectionTimer.current) window.clearTimeout(audioSelectionTimer.current);
    if (tapTimer.current) window.clearTimeout(tapTimer.current);
    if (seekFeedbackTimer.current) window.clearTimeout(seekFeedbackTimer.current);
    if (seekRequestTimer.current) window.clearTimeout(seekRequestTimer.current);
  }, []);
  useEffect(() => {
    const refresh = () => { void fetch(`/api/watch/${encodeURIComponent(mediaId)}`).then(response => response.ok ? response.json() as Promise<WatchPayload> : null).then(next => {
      if (!next) return;
      setPlayback(currentPlayback => ({ ...currentPlayback, qualities: next.qualities, adaptive: next.adaptive, originalAdaptive: next.originalAdaptive }));
    }).catch(() => undefined); };
    window.addEventListener('renflix:catalog-changed', refresh);
    return () => window.removeEventListener('renflix:catalog-changed', refresh);
  }, [mediaId]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return () => undefined;
    applyCaptionSelection(video, caption);
    const timer = window.setTimeout(() => { if (videoRef.current === video) applyCaptionSelection(video, caption); }, 250);
    return () => window.clearTimeout(timer);
  }, [caption, mediaId, subtitles]);
  useEffect(() => {
    if (!media) return;
    const controller = new AbortController();
    fetch(`/api/progress?mediaId=${encodeURIComponent(mediaId)}`, { signal: controller.signal }).then((response) => response.ok ? response.json() as Promise<{ progress?: Record<string, { positionSeconds: number; durationSeconds: number }> }> : null).then((data) => {
      const item = data?.progress?.[mediaId];
      if (item && item.positionSeconds > 20 && !controller.signal.aborted && videoRef.current?.paused) { setResumeSeconds(item.positionSeconds); setShowResume(true); }
    }).catch(() => undefined);
    return () => controller.abort();
  }, [media, mediaId]);
  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === 'hidden') void saveProgress(); };
    window.addEventListener('pagehide', saveProgress);
    document.addEventListener('visibilitychange', onHidden);
    return () => { window.removeEventListener('pagehide', saveProgress); document.removeEventListener('visibilitychange', onHidden); };
  }, [saveProgress]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement)?.closest('input, textarea, select, button, a, [contenteditable="true"]')) return;
      if (event.key === ' ') { event.preventDefault(); togglePlay(); }
      if (event.key === 'ArrowRight') { event.preventDefault(); skip(10); }
      if (event.key === 'ArrowLeft') { event.preventDefault(); skip(-10); }
      if (event.key.toLowerCase() === 'm' && videoRef.current) videoRef.current.muted = !videoRef.current.muted;
      if (event.key.toLowerCase() === 'f') void toggleFullscreen();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return <main className="watch-shell">
    <header className="studio-topbar"><Link className="brand" href="/"><span className="brand-wordmark">RenFlix</span></Link><Link className="back-link" href={media ? `/title/${media.titleId}` : '/#catalog'}>{media?.titleKind === 'series' ? '← К сериям' : media ? '← К фильму' : '← Каталог'}</Link></header>
    <div className="player-layout"><div className="player-column">
      <div ref={frameRef} className={`player-frame ${!media ? 'player-empty' : ''} ${controlsVisible ? '' : 'controls-hidden'}`}>
        <div className="video-stage">
          {media ? <video ref={videoRef} className="video-element" src={initialSource} poster={media.posterUrl ?? undefined} crossOrigin="anonymous" playsInline preload="metadata" x-webkit-airplay="allow"
            onLoadedMetadata={(event) => { const video = event.currentTarget; setDuration(video.duration); updateBuffered(video); if (!switching.current) { setOriginalHeight(video.videoHeight || null); setBuffering(false); } }}
            onProgress={(event) => updateBuffered(event.currentTarget)}
            onWaiting={() => setBuffering(true)} onSeeking={(event) => setBuffering(!timeIsBuffered(event.currentTarget, event.currentTarget.currentTime))}
            onSeeked={(event) => { if (!switching.current) { updateBuffered(event.currentTarget); setBuffering(event.currentTarget.readyState < 3); } }}
            onCanPlay={() => { if (!switching.current) setBuffering(false); }} onPlaying={() => { setPlaying(true); setBuffering(false); }}
            onTimeUpdate={(event) => { if (!switching.current) { if (pendingSeekTarget.current === null && !sliderSeeking.current) setCurrent(event.currentTarget.currentTime); if (Math.abs(event.currentTarget.currentTime - lastSaved.current) > 10) void saveProgress(); } }}
            onPlay={() => { setPlaying(true); setShowResume(false); recordPlay(); }} onPause={() => { setPlaying(false); if (!switching.current) { setBuffering(false); void saveProgress(); } }} onEnded={() => { setPlaying(false); setBuffering(false); void saveProgress(); }}
            onRateChange={(event) => setSpeed(event.currentTarget.playbackRate)} onVolumeChange={(event) => setVolume(event.currentTarget.muted ? 0 : event.currentTarget.volume)}
            onError={(event) => { if (!switching.current) { setBuffering(false); const code = event.currentTarget.error?.code; setError(code === 2 ? 'Не удалось подгрузить видео. Проверьте соединение.' : code === 3 ? 'Не удалось декодировать видео. Попробуйте другое качество.' : 'Источник видео недоступен. Обновите страницу или попробуйте позже.'); } }}>
            {subtitles.map((subtitle) => <track key={`${mediaId}:${subtitle.id}`} kind="subtitles" src={subtitle.url} srcLang={subtitle.language} label={subtitle.label} default={subtitle.isDefault} onLoad={() => { if (videoRef.current) applyCaptionSelection(videoRef.current, caption); }} />)}
          </video> : <div className="empty-player-message"><span className="empty-play"><PlaybackIcon /></span><p>Видео не найдено</p><Link className="back-link" href="/">Вернуться в каталог</Link></div>}
          {media && <button type="button" className="video-interaction-layer" aria-label="Одно нажатие — пауза, двойное слева или справа — перемотка на 10 секунд" onClick={handleVideoTap} onDoubleClick={(event) => event.preventDefault()} />}
          {seekFeedback && <div key={seekFeedback.key} className={`seek-feedback ${seekFeedback.direction < 0 ? 'seek-feedback-back' : 'seek-feedback-forward'}`} aria-live="polite"><strong>{seekFeedback.direction < 0 ? '−10' : '+10'}</strong><span>секунд</span></div>}
          {media && !playing && !buffering && !changingQuality && !error && <button className="center-play" type="button" aria-label="Воспроизвести видео" onClick={togglePlay}><PlaybackIcon /></button>}
          {media && (buffering || changingQuality) && !error && <div className="player-buffering" role="status"><span className="buffering-spinner" aria-hidden="true" /><span>{changingQuality ? 'Переключение качества…' : 'Загрузка видео…'}</span></div>}
          {showResume && media && <div className="resume-toast" role="status"><span>Продолжить с {formatTime(resumeSeconds)}?</span><button type="button" onClick={() => { const video = videoRef.current; if (video && video.readyState >= 1) { video.currentTime = Math.min(resumeSeconds, Math.max(0, video.duration - .05)); setCurrent(video.currentTime); setShowResume(false); togglePlay(); } }}>Продолжить</button><button type="button" onClick={() => setShowResume(false)}>С начала</button></div>}
          {shouldOfferNextEpisode(current, duration, nextEpisode?.id) && <button className="next-episode-button" type="button" disabled={openingNext} aria-label={nextEpisode?.episodeTitle ? `К следующей серии: ${nextEpisode.episodeTitle}` : 'К следующей серии'} onClick={() => void openNextEpisode()}><span>{openingNext ? 'Открываю…' : 'К следующей серии'}</span><b aria-hidden="true">→</b></button>}
          {error && <div className="player-error" role="alert"><p>{error}</p><button type="button" className="secondary-button" onClick={() => void retryPlayback()}>Повторить загрузку</button></div>}
        </div>
        {media && <div className="player-controls">
          <div className="seek-row"><span>{formatTime(current)}</span><div className="seek-timeline"><div className="seek-track" aria-hidden="true">{buffered.map((range, index) => <span key={index} className="seek-buffered" style={{ left: `${range.start}%`, width: `${range.width}%` }} />)}<span className="seek-played" style={{ width: `${duration > 0 ? Math.min(100, current / duration * 100) : 0}%` }} /></div><input aria-label="Позиция воспроизведения" type="range" min="0" max={Number.isFinite(duration) ? duration : 0} step="0.1" value={current} disabled={changingQuality} onPointerDown={() => { sliderSeeking.current = true; }} onPointerUp={(event) => { sliderSeeking.current = false; seekTo(Number(event.currentTarget.value)); }} onPointerCancel={(event) => { sliderSeeking.current = false; seekTo(Number(event.currentTarget.value)); }} onBlur={(event) => { if (sliderSeeking.current) { sliderSeeking.current = false; seekTo(Number(event.currentTarget.value)); } }} onChange={(event) => { const value = Number(event.target.value); setCurrent(value); if (!sliderSeeking.current) scheduleSeek(value); }} /></div><span>{formatTime(duration)}</span></div>
          <div className="control-row">
            <button type="button" className="control-button play-control" disabled={changingQuality} aria-label={playing ? 'Пауза' : 'Воспроизвести'} onClick={togglePlay}><PlaybackIcon playing={playing} /></button>
            <label className="volume-control"><span className="sr-only">Громкость</span><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4ZM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" /></svg><input aria-label="Громкость" disabled={changingQuality} type="range" min="0" max="1" step="0.05" value={volume} onChange={(event) => { const value = Number(event.target.value); if (videoRef.current) { videoRef.current.volume = value; videoRef.current.muted = value === 0; } }} /></label>
            <span className="control-spacer" />
            <label className="player-select speed-select"><span className="sr-only">Скорость воспроизведения</span><NativeSelect aria-label="Скорость воспроизведения" disabled={changingQuality} value={speed} onChange={(event) => { if (videoRef.current) videoRef.current.playbackRate = Number(event.target.value); }}>{[.75, 1, 1.25, 1.5, 2].map((value) => <option key={value} value={value}>{value}×</option>)}</NativeSelect></label>
            <label className="player-select quality-select"><span className="sr-only">Качество видео</span><NativeSelect aria-label="Качество видео" disabled={changingQuality} value={quality} onChange={(event) => void changeQuality(event.target.value)}>{playback.adaptive && <option value="auto">Авто</option>}{!playback.originalAdaptive && <option value="original">Оригинал{originalHeight ? ` · ${originalHeight}p` : ''}</option>}{qualities.filter(item => !playback.adaptive || item.adaptive).map((item) => <option value={item.id} key={item.id}>{item.height}p</option>)}</NativeSelect></label>
            {audioTracks.length > 1 && <label className="player-select audio-select"><span className="sr-only">Аудиодорожка</span><NativeSelect aria-label="Аудиодорожка" value={audioTrack} disabled={changingQuality} onChange={(event) => { const id = event.target.value; setAudioTrack(id); applyAudioTrack(playback, id); }}>{audioTracks.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</NativeSelect></label>}
            {subtitles.length > 0 && <label className="player-select caption-select"><span className="sr-only">Субтитры</span><NativeSelect aria-label="Субтитры" value={caption} disabled={changingQuality} onChange={(event) => { const value = event.target.value; setCaption(value); if (videoRef.current) applyCaptionSelection(videoRef.current, value); }}><option value="off">CC выкл.</option>{subtitles.map((item, index) => <option key={item.id} value={index}>{item.label}</option>)}</NativeSelect></label>}
            <button type="button" className="control-button pip-control" onClick={() => void togglePip()} aria-label="Картинка в картинке"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="2.5" y="4.5" width="19" height="15" rx="2" /><rect x="11" y="11" width="8" height="6" rx="1" fill="currentColor" /></svg></button>
            <button type="button" className="control-button" onClick={() => void toggleFullscreen()} aria-label="Полный экран"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" /></svg></button>
          </div>
        </div>}
      </div>
      {notice && <p className="player-notice" role="status">{notice}</p>}
      <div className="watch-heading"><div><p className="section-kicker">{episodeContext}</p><h1>{media?.episodeTitle ?? media?.titleName ?? 'Видео не найдено'}</h1></div>{media?.canEdit && <Link className="watch-edit-link" href={`/studio/${media.titleId}`}>Редактировать ↗</Link>}</div>
      <p className="watch-tip">Двойное нажатие слева или справа — 10 секунд · ← → — 10 секунд · F — полный экран</p>
    </div></div>
  </main>;
}
