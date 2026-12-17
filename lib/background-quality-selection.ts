import type { CatalogMedia } from './catalog-types.ts';
import { episodeSlotFromFile, type EpisodeFileLike } from './episode-file-slots.ts';

export const BACKGROUND_QUALITY_TARGETS = [360, 720] as const;

type QualitySourceFile = EpisodeFileLike & { size: number };
type QualityMedia = Pick<CatalogMedia, 'id' | 'seasonNumber' | 'episodeNumber' | 'episodeTitle' | 'fileName' | 'sourceWidth' | 'sourceHeight' | 'qualities'>;

export type QualitySourceMatch<T extends QualitySourceFile> = {
  file: T;
  media: QualityMedia;
  targets: number[];
};

export type QualitySourcePlan<T extends QualitySourceFile> = {
  matches: QualitySourceMatch<T>[];
  unmatched: T[];
};

function baseName(value: string) {
  return value.replace(/\\/g, '/').split('/').pop()?.replace(/\.[^.]+$/, '').trim().toLocaleLowerCase('ru') ?? '';
}

export function missingBackgroundQualities(media: Pick<QualityMedia, 'qualities' | 'sourceHeight'>) {
  const existing = new Set(media.qualities.map((quality) => quality.height));
  return BACKGROUND_QUALITY_TARGETS.filter((height) => !existing.has(height) && (media.sourceHeight == null || media.sourceHeight > height));
}

export function qualityMediaLabel(media: QualityMedia) {
  if (media.episodeNumber == null) return media.episodeTitle || media.fileName;
  return `S${String(media.seasonNumber ?? 1).padStart(2, '0')}E${String(media.episodeNumber).padStart(2, '0')}${media.episodeTitle ? ` · ${media.episodeTitle}` : ''}`;
}

export function planBackgroundQualitySources<T extends QualitySourceFile>(kind: 'film' | 'series', media: QualityMedia[], files: T[]): QualitySourcePlan<T> {
  const claimed = new Set<string>();
  const matches: QualitySourceMatch<T>[] = [];
  const unmatched: T[] = [];

  for (const file of files) {
    let selected = media.find((item) => !claimed.has(item.id) && baseName(item.fileName) === baseName(file.name));
    if (!selected && kind === 'series') {
      const slot = episodeSlotFromFile(file);
      if (slot.seasonNumber != null && slot.episodeNumber != null) {
        selected = media.find((item) => !claimed.has(item.id)
          && (item.seasonNumber ?? 1) === slot.seasonNumber
          && item.episodeNumber === slot.episodeNumber);
      }
    }
    if (!selected && kind === 'film' && files.length === 1 && media.length === 1 && !claimed.has(media[0].id)) selected = media[0];
    if (!selected) { unmatched.push(file); continue; }
    claimed.add(selected.id);
    matches.push({ file, media: selected, targets: missingBackgroundQualities(selected) });
  }

  return { matches, unmatched };
}
