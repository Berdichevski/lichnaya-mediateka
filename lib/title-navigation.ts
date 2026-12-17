import type { CatalogMedia } from './catalog-types.ts';

export type WatchProgress = { positionSeconds: number; durationSeconds: number; updatedAt?: number };
export type ProgressMap = Record<string, WatchProgress>;

export function watchPercent(progress?: WatchProgress) {
  if (!progress || !Number.isFinite(progress.durationSeconds) || progress.durationSeconds <= 0 || !Number.isFinite(progress.positionSeconds)) return 0;
  return Math.max(0, Math.min(100, progress.positionSeconds / progress.durationSeconds * 100));
}

export function isWatched(progress?: WatchProgress) { return watchPercent(progress) >= 95; }

export function orderedEpisodes(media: CatalogMedia[]) {
  return [...media].sort((a, b) => (a.seasonNumber ?? 1) - (b.seasonNumber ?? 1) || (a.episodeNumber ?? 1) - (b.episodeNumber ?? 1));
}

export function titleSeasons(media: CatalogMedia[]) {
  const seasons = new Map<number, CatalogMedia[]>();
  for (const episode of orderedEpisodes(media)) {
    const number = episode.seasonNumber ?? 1;
    const list = seasons.get(number) ?? [];
    list.push(episode); seasons.set(number, list);
  }
  return Array.from(seasons, ([number, episodes]) => ({ number, episodes }));
}

export function watchTarget(media: CatalogMedia[], progress: ProgressMap) {
  const ordered = orderedEpisodes(media);
  const latest = ordered.filter((item) => (progress[item.id]?.positionSeconds ?? 0) > 0)
    .sort((a, b) => (progress[b.id]?.updatedAt ?? 0) - (progress[a.id]?.updatedAt ?? 0))[0];
  if (!latest) return ordered[0] ?? null;
  if (!isWatched(progress[latest.id])) return latest;
  return ordered.slice(ordered.indexOf(latest) + 1).find((item) => !isWatched(progress[item.id]))
    ?? ordered.find((item) => !isWatched(progress[item.id])) ?? ordered[0] ?? null;
}

export function russianCount(count: number, words: [string, string, string]) {
  const n = Math.abs(count) % 100;
  return `${count} ${words[n >= 11 && n <= 14 ? 2 : n % 10 === 1 ? 0 : n % 10 >= 2 && n % 10 <= 4 ? 1 : 2]}`;
}

export function episodeCount(count: number) { return russianCount(count, ['серия', 'серии', 'серий']); }
export function seasonCount(media: CatalogMedia[]) { return russianCount(titleSeasons(media).length, ['сезон', 'сезона', 'сезонов']); }
