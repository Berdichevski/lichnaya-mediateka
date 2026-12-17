import { RequestError } from './request-security.ts';
import { MAX_RELEASE_FILES } from './video-formats.ts';

export function releaseEpisodeNames(value: FormDataEntryValue, count: number) {
  if (typeof value !== 'string' || value.length > MAX_RELEASE_FILES * 700) throw new RequestError('Некорректные названия серий.', 400);
  let names: unknown;
  try { names = JSON.parse(value); } catch { throw new RequestError('Некорректные названия серий.', 400); }
  if (!Array.isArray(names) || names.length > MAX_RELEASE_FILES || names.some((name) => typeof name !== 'string' || name.trim().length > 300)) throw new RequestError(`Не более ${MAX_RELEASE_FILES} названий, до 300 символов в каждом.`, 400);
  const titles = names as string[];
  return Array.from({ length: count }, (_, index) => titles[index]?.trim() || `Серия ${index + 1}`);
}

export function titleFields(form: FormData) {
  const text = (key: string, max: number) => {
    const value = form.get(key);
    if (value != null && typeof value !== 'string') throw new RequestError('Некорректные метаданные.', 400);
    const result = String(value ?? '').trim();
    if (result.length > max) throw new RequestError('Слишком длинное название или описание.', 400);
    return result;
  };
  const name = text('name', 300);
  const kind = text('kind', 10);
  if (!name || !['film', 'series'].includes(kind)) throw new RequestError('Укажите название и тип релиза.', 400);
  const yearText = text('year', 4);
  const year = yearText ? Number(yearText) : null;
  if (year != null && (!Number.isInteger(year) || year < 1800 || year > 2200)) throw new RequestError('Проверьте год выпуска.', 400);
  const ratingText = text('rating', 10);
  const rating = ratingText ? Number(ratingText) : null;
  if (rating != null && (!Number.isFinite(rating) || rating < 0 || rating > 10)) throw new RequestError('Рейтинг должен быть от 0 до 10.', 400);
  const sourceUrl = text('sourceUrl', 2048) || null;
  if (sourceUrl) {
    try { const url = new URL(sourceUrl); if (url.protocol !== 'https:' || url.username || url.password) throw new Error(); }
    catch { throw new RequestError('Укажите корректную HTTPS-ссылку на источник.', 400); }
  }
  return { name, kind: kind as 'film' | 'series', year, rating: rating == null ? null : Math.round(rating * 10) / 10, sourceUrl, description: text('description', 10000) || null, genre: text('genre', 300) || null };
}

export function editedEpisodes(value: FormDataEntryValue | null, ids: string[], kind: 'film' | 'series') {
  if (typeof value !== 'string' || value.length > 100000) throw new RequestError('Некорректные данные серий.', 400);
  let entries: unknown;
  try { entries = JSON.parse(value); } catch { throw new RequestError('Некорректные данные серий.', 400); }
  if (!Array.isArray(entries) || entries.length !== ids.length) throw new RequestError('Список серий изменился. Обновите редактор.', 409);
  const seen = new Set<string>();
  const numbers = new Set<string>();
  return entries.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object') throw new RequestError('Некорректная серия.', 400);
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== 'string' || !ids.includes(item.id) || seen.has(item.id)) throw new RequestError('Некорректный список серий.', 400);
    seen.add(item.id);
    const episodeTitle = typeof item.episodeTitle === 'string' ? item.episodeTitle.trim() : '';
    if (episodeTitle.length > 300) throw new RequestError('Название серии слишком длинное.', 400);
    const seasonNumber = kind === 'series' ? Number(item.seasonNumber) : null;
    const episodeNumber = kind === 'series' ? Number(item.episodeNumber) : null;
    if (kind === 'series') {
      if (![seasonNumber, episodeNumber].every((n) => Number.isInteger(n) && n! >= 1 && n! <= 10000)) throw new RequestError('Укажите положительные номера сезонов и серий.', 400);
      const key = `${seasonNumber}:${episodeNumber}`;
      if (numbers.has(key)) throw new RequestError('Номера серий внутри сезона не должны повторяться.', 400);
      numbers.add(key);
    }
    return { id: item.id, episodeTitle: kind === 'series' ? episodeTitle || `Серия ${episodeNumber}` : null, seasonNumber, episodeNumber };
  });
}
