export default function PlaybackIcon({ playing = false }: { playing?: boolean }) {
  return <svg className="playback-icon" width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
    {playing ? <><rect x="5.5" y="4" width="4.5" height="16" rx="1.5" /><rect x="14" y="4" width="4.5" height="16" rx="1.5" /></> : <path d="M7 4.8c0-1.2 1.3-1.9 2.3-1.2l11 7.2a1.45 1.45 0 0 1 0 2.4l-11 7.2c-1 .7-2.3 0-2.3-1.2Z" />}
  </svg>;
}
