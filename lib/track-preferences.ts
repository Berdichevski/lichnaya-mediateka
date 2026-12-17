export type TrackDescriptor = { id: string; label: string; language: string; isDefault: boolean };

export type EpisodeTrackSelection = { audioId: string; caption: string };

function normalizeLabel(value: string) {
  return value.normalize('NFKC').trim().toLocaleLowerCase().replace(/[\s._-]+/g, ' ');
}

function normalizeLanguage(value: string) {
  return value.trim().toLowerCase().replace(/_/g, '-');
}

function preferredTrackIndex(tracks: TrackDescriptor[], previous?: TrackDescriptor) {
  if (!previous) return -1;
  const label = normalizeLabel(previous.label);
  const language = normalizeLanguage(previous.language);
  const exact = tracks.findIndex((track) => normalizeLabel(track.label) === label && normalizeLanguage(track.language) === language);
  if (exact >= 0) return exact;
  const sameLabel = tracks.findIndex((track) => normalizeLabel(track.label) === label);
  if (sameLabel >= 0) return sameLabel;
  if (language && language !== 'und') {
    const sameLanguage = tracks.map((track, index) => ({ track, index })).filter(({ track }) => normalizeLanguage(track.language) === language);
    if (sameLanguage.length === 1) return sameLanguage[0]!.index;
  }
  return -1;
}

function defaultTrackIndex(tracks: TrackDescriptor[]) {
  return tracks.findIndex((track) => track.isDefault);
}

function defaultAudioId(tracks: TrackDescriptor[]) {
  const preferred = defaultTrackIndex(tracks);
  return tracks[preferred >= 0 ? preferred : 0]?.id ?? '';
}

function defaultCaption(tracks: TrackDescriptor[]) {
  const preferred = defaultTrackIndex(tracks);
  return preferred >= 0 ? String(preferred) : 'off';
}

/**
 * Track ids are local to one media package (audio-0, subtitle-0), so carrying
 * an id or index to another episode can silently select a different language.
 * Match the human metadata instead and fall back to that episode's defaults.
 */
export function episodeTrackSelection(
  previousAudio: TrackDescriptor[],
  previousSubtitles: TrackDescriptor[],
  previousAudioId: string,
  previousCaption: string,
  nextAudio: TrackDescriptor[],
  nextSubtitles: TrackDescriptor[],
): EpisodeTrackSelection {
  const previousAudioTrack = previousAudio.find((track) => track.id === previousAudioId);
  const audioIndex = preferredTrackIndex(nextAudio, previousAudioTrack);
  const audioId = audioIndex >= 0 ? nextAudio[audioIndex]!.id : defaultAudioId(nextAudio);

  if (previousCaption === 'off') return { audioId, caption: 'off' };
  const previousSubtitle = previousSubtitles[Number(previousCaption)];
  const captionIndex = preferredTrackIndex(nextSubtitles, previousSubtitle);
  return { audioId, caption: captionIndex >= 0 ? String(captionIndex) : defaultCaption(nextSubtitles) };
}

export function applyCaptionSelection(video: HTMLVideoElement, caption: string) {
  Array.from(video.textTracks).forEach((track, index) => { track.mode = String(index) === caption ? 'showing' : 'disabled'; });
}
