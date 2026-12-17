export type ParsedMetadata = { title: string | null; description: string | null; year: number | null; rating: number | null; genre: string | null; kind: 'film' | 'series'; posterUrl: string | null; sourceUrl: string; notice?: string | null };

export async function lookupEpisodeNames(url: string, signal?: AbortSignal) {
  const response = await fetch('/api/metadata/episodes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }), signal });
  const data = await response.json() as { episodes?: import('./episode-metadata').EpisodeName[]; error?: string };
  if (!response.ok || !data.episodes?.length) throw new Error(data.error ?? 'Названия серий не найдены.');
  return data.episodes;
}

export async function lookupMetadata(url: string) {
  const response = await fetch('/api/metadata', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
  const data = await response.json() as { metadata?: ParsedMetadata; episodes?: import('./episode-metadata').EpisodeName[]; error?: string };
  if (!response.ok || !data.metadata) throw new Error(data.error ?? 'Не удалось получить метаданные.');
  let poster: File | null = null;
  let notice = data.metadata.notice ?? 'Метаданные загружены — проверьте поля и сохраните.';
  if (data.metadata.posterUrl) {
    try {
      const cover = await fetch('/api/posters/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: data.metadata.posterUrl }) });
      if (!cover.ok) throw new Error();
      const blob = await cover.blob();
      const extension = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
      poster = new File([blob], `poster.${extension}`, { type: blob.type });
    } catch { notice += ' Обложка не загрузилась — выберите файл вручную или повторите импорт.'; }
  } else { notice += ' В источнике нет обложки — можно добавить свою.'; }
  return { metadata: data.metadata, episodes: data.episodes, poster, notice };
}
