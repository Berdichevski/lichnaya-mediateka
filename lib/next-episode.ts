export const NEXT_EPISODE_LEAD_SECONDS = 60;

export type CompletedEpisodeProgress = {
  mediaId: string;
  positionSeconds: number;
  durationSeconds: number;
};

export function shouldOfferNextEpisode(current: number, duration: number, nextMediaId?: string | null) {
  return Boolean(nextMediaId && Number.isFinite(current) && Number.isFinite(duration) && duration > 0
    && current >= Math.max(0, duration - NEXT_EPISODE_LEAD_SECONDS));
}

export function completedEpisodeProgress(mediaId: string, duration: number): CompletedEpisodeProgress {
  if (!mediaId || !Number.isFinite(duration) || duration <= 0) throw new Error('Некорректная длительность серии.');
  const completedAt = Math.max(1, Math.round(duration));
  return { mediaId, positionSeconds: completedAt, durationSeconds: completedAt };
}

export function nextEpisodePath(mediaId: string) {
  if (!mediaId) throw new Error('Следующая серия не найдена.');
  return `/watch/${encodeURIComponent(mediaId)}`;
}

export async function completeAndOpenNext(
  mediaId: string,
  nextMediaId: string,
  duration: number,
  save: (progress: CompletedEpisodeProgress) => Promise<boolean>,
  navigate: (path: string) => void | Promise<void>,
) {
  const progress = completedEpisodeProgress(mediaId, duration);
  if (!await save(progress)) throw new Error('Не удалось сохранить просмотр серии.');
  await navigate(nextEpisodePath(nextMediaId));
}
