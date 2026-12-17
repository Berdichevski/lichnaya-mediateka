export type EpisodeFileLike = { name: string; webkitRelativePath?: string };
export type EpisodeSlot = { seasonNumber: number; episodeNumber: number };
export type PlannedEpisode<T> = EpisodeSlot & { file: T; inferredSeason: boolean; inferredEpisode: boolean };

function bounded(value: string | undefined) {
  if (!value) return null;
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= 10000 ? number : null;
}

export function episodeSlotFromFile(file: EpisodeFileLike): { seasonNumber: number | null; episodeNumber: number | null } {
  const source = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
  const compact = source.match(/(?:^|[^a-zа-я0-9])s(\d{1,4})[\s._-]*e(\d{1,4})(?:[^0-9]|$)/i)
    ?? source.match(/(?:^|[^0-9])(\d{1,4})x(\d{1,4})(?:[^0-9]|$)/i);
  if (compact) return { seasonNumber: bounded(compact[1]), episodeNumber: bounded(compact[2]) };

  const season = source.match(/(?:^|[/\s._-])(?:season|сезон)[\s._-]*(\d{1,4})(?:[/\s._-]|$)/i)
    ?? source.match(/(?:^|[/\s._-])(\d{1,4})[\s._-]*(?:season|сезон)(?:[/\s._-]|$)/i);
  const fileName = file.name.replace(/\.[^.]+$/, '');
  const episode = fileName.match(/(?:^|[^a-zа-я0-9])(?:episode|эпизод|серия|e)[\s._-]*(\d{1,4})(?:[^0-9]|$)/i);
  return { seasonNumber: bounded(season?.[1]), episodeNumber: bounded(episode?.[1]) };
}

export function planEpisodeFiles<T extends EpisodeFileLike>(
  files: T[],
  defaultSeason: number,
  firstEpisode: number,
  occupied: EpisodeSlot[] = [],
): PlannedEpisode<T>[] {
  const safeSeason = Number.isInteger(defaultSeason) && defaultSeason >= 1 && defaultSeason <= 10000 ? defaultSeason : 1;
  const safeFirst = Number.isInteger(firstEpisode) && firstEpisode >= 1 && firstEpisode <= 10000 ? firstEpisode : 1;
  const parsed = files.map((file) => ({ file, ...episodeSlotFromFile(file) })).sort((a, b) => {
    const aSeason = a.seasonNumber ?? safeSeason;
    const bSeason = b.seasonNumber ?? safeSeason;
    return aSeason - bSeason
      || (a.episodeNumber ?? Number.MAX_SAFE_INTEGER) - (b.episodeNumber ?? Number.MAX_SAFE_INTEGER)
      || (a.file.webkitRelativePath || a.file.name).localeCompare(b.file.webkitRelativePath || b.file.name, 'ru', { numeric: true, sensitivity: 'base' });
  });
  const nextBySeason = new Map<number, number>();
  for (const slot of occupied) nextBySeason.set(slot.seasonNumber, Math.max(nextBySeason.get(slot.seasonNumber) ?? 1, slot.episodeNumber + 1));
  nextBySeason.set(safeSeason, Math.max(nextBySeason.get(safeSeason) ?? 1, safeFirst));

  return parsed.map((entry) => {
    const seasonNumber = entry.seasonNumber ?? safeSeason;
    const episodeNumber = entry.episodeNumber ?? nextBySeason.get(seasonNumber) ?? 1;
    nextBySeason.set(seasonNumber, Math.max(nextBySeason.get(seasonNumber) ?? 1, episodeNumber + 1));
    return {
      file: entry.file,
      seasonNumber,
      episodeNumber,
      inferredSeason: entry.seasonNumber != null,
      inferredEpisode: entry.episodeNumber != null,
    };
  });
}
