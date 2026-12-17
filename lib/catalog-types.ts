export type QualityVariant = { id: string; height: number; width: number; durationSeconds: number; fileName: string; contentType: string; sizeBytes: number; adaptive: boolean };
export type CatalogMedia = {
  id: string; seasonNumber: number | null; episodeNumber: number | null; episodeTitle: string | null;
  fileName: string; contentType: string; sizeBytes: number; sourceWidth: number | null; sourceHeight: number | null;
  subtitles: Array<{ id: string; label: string; language: string }>;
  qualities: QualityVariant[];
};
export type CatalogTitle = {
  id: string; name: string; kind: 'film' | 'series'; description: string | null; year: number | null;
  genre: string | null; rating: number | null; sourceUrl: string | null; posterKey: string | null;
  posterUrl: string | null; createdAt: number; updatedAt: number; media: CatalogMedia[];
  canEdit: boolean;
  processing?: import('./processing').ProcessingStatus[];
};
