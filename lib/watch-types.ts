import type { QualityVariant } from './catalog-types';

export type WatchSubtitle = { id: string; label: string; language: string; url: string; isDefault: boolean };
export type WatchAudioTrack = { id: string; label: string; language: string; isDefault: boolean };
export type WatchMedia = {
  id: string; titleId: string; canEdit: boolean; posterUrl: string | null; titleName: string; titleKind: 'film' | 'series';
  episodeTitle: string | null; seasonNumber: number | null; episodeNumber: number | null; contentType: string;
} | null;
export type WatchNextEpisode = { id: string; episodeTitle: string | null; seasonNumber: number | null; episodeNumber: number | null } | null;
export type WatchPayload = { mediaId: string; media: WatchMedia; nextEpisode: WatchNextEpisode; subtitles: WatchSubtitle[]; audioTracks: WatchAudioTrack[]; qualities: QualityVariant[]; adaptive: boolean; originalAdaptive: boolean };
