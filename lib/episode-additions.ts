import { RequestError } from './request-security.ts';
import { MAX_RELEASE_FILES } from './video-formats.ts';

export type EpisodeAddition = { uploadId: string; seasonNumber: number; episodeNumber: number; episodeTitle: string };
type EpisodeSlot = { seasonNumber: number | null; episodeNumber: number | null };

export function nextEpisodeNumber(media: EpisodeSlot[], season: number) {
  return media.reduce((highest, episode, index) => (episode.seasonNumber ?? 1) === season ? Math.max(highest, episode.episodeNumber ?? index + 1) : highest, 0) + 1;
}

export function parseEpisodeAdditions(value: FormDataEntryValue | null): EpisodeAddition[] {
  if (typeof value !== 'string' || value.length > 100000) throw new RequestError('Некорректные данные новых серий.', 400);
  let entries: unknown;
  try { entries = JSON.parse(value); } catch { throw new RequestError('Некорректные данные новых серий.', 400); }
  if (!Array.isArray(entries) || !entries.length || entries.length > MAX_RELEASE_FILES) throw new RequestError(`Выберите от 1 до ${MAX_RELEASE_FILES} серий.`, 400);
  const ids = new Set<string>();
  const slots = new Set<string>();
  return entries.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new RequestError('Некорректная серия.', 400);
    const item = entry as Record<string, unknown>;
    if (typeof item.uploadId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.uploadId) || ids.has(item.uploadId)) throw new RequestError('Некорректный или повторяющийся видеофайл.', 400);
    ids.add(item.uploadId);
    const { seasonNumber, episodeNumber } = item;
    if (![seasonNumber, episodeNumber].every((number) => typeof number === 'number' && Number.isInteger(number) && number >= 1 && number <= 10000)) throw new RequestError('Номера сезонов и серий должны быть от 1 до 10000.', 400);
    const slot = `${seasonNumber}:${episodeNumber}`;
    if (slots.has(slot)) throw new RequestError('Номера серий внутри сезона не должны повторяться.', 400);
    slots.add(slot);
    if (item.episodeTitle != null && typeof item.episodeTitle !== 'string') throw new RequestError('Некорректное название серии.', 400);
    const episodeTitle = String(item.episodeTitle ?? '').trim() || `Серия ${episodeNumber}`;
    if (episodeTitle.length > 300) throw new RequestError('Название серии слишком длинное.', 400);
    return { uploadId: item.uploadId, seasonNumber: seasonNumber as number, episodeNumber: episodeNumber as number, episodeTitle };
  });
}

export function assertEpisodeSlotsAvailable(additions: EpisodeSlot[], existing: EpisodeSlot[]) {
  const occupied = new Set(existing.map((episode, index) => `${episode.seasonNumber ?? 1}:${episode.episodeNumber ?? index + 1}`));
  for (const episode of additions) {
    if (occupied.has(`${episode.seasonNumber}:${episode.episodeNumber}`)) throw new RequestError(`В сезоне ${episode.seasonNumber} уже есть серия ${episode.episodeNumber}. Выберите другой номер.`, 409);
  }
}

export function episodeSubtitles(form: FormData, uploadIds: string[]) {
  const subtitles: Array<{ uploadId: string; file: File }> = [];
  let bytes = 0;
  for (const [key, value] of form.entries()) {
    if (!(value instanceof File) && !key.startsWith('subtitles:')) continue;
    const uploadId = key.slice('subtitles:'.length);
    if (!key.startsWith('subtitles:') || !uploadIds.includes(uploadId) || !(value instanceof File) || !value.size || value.name.length > 300 || !/\.(srt|vtt)$/i.test(value.name)) throw new RequestError('Прикрепите субтитры SRT/VTT к конкретной новой серии.', 400);
    bytes += value.size;
    if (value.size > 2 * 1024 ** 2 || bytes > 6 * 1024 ** 2 || subtitles.length >= MAX_RELEASE_FILES) throw new RequestError(`Субтитры: до 2 МБ на файл, до 6 МБ и ${MAX_RELEASE_FILES} файлов за раз.`, 400);
    subtitles.push({ uploadId, file: value });
  }
  return subtitles;
}
