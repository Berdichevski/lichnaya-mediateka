export const STATE_KEY = 'renflix-deeplex-parser-v1';

export const DEFAULT_COLLECTION_URL =
  'https://watch.deeplex.cc/more/L3YyL2NvbGxlY3Rpb25zL3RvcC9tb3ZpZXM=?title=%D0%A2%D0%BE%D0%BF%D0%BE%D0%B2%D1%8B%D0%B5+%D1%84%D0%B8%D0%BB%D1%8C%D0%BC%D1%8B&nextPage=%2Fv2%2Fcollections%2Ftop%2Fmovies&isHistory=false&isFavorites=false';

export function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function parseDeeplexPageUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'watch.deeplex.cc') return null;
    const match = url.pathname.match(/^\/(?:ov|watch)\/(movie|tv)\/(\d+)\/?$/);
    return match ? { kind: match[1] === 'tv' ? 'series' : 'film', deeplexType: match[1], deeplexId: match[2] } : null;
  } catch {
    return null;
  }
}

export function isAllowedPlaybackUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'deeplex.cc' || url.hostname.endsWith('.deeplex.cc'));
  } catch {
    return false;
  }
}

export function resultKey(item) {
  if (item?.deeplexType && item?.deeplexId) return `${item.deeplexType}:${item.deeplexId}`;
  return `${cleanText(item?.title).toLocaleLowerCase('ru-RU')}|${cleanText(item?.poster)}`;
}

export function mergeResult(items, incoming) {
  const next = Array.isArray(items) ? [...items] : [];
  const key = resultKey(incoming);
  const index = next.findIndex((item) => resultKey(item) === key);
  if (index >= 0) next[index] = { ...next[index], ...incoming };
  else next.push(incoming);
  return next;
}

export function mergeSeriesEpisode(seasons, incoming) {
  const next = (Array.isArray(seasons) ? seasons : []).map((season) => ({
    ...season,
    episodes: Array.isArray(season.episodes) ? [...season.episodes] : [],
  }));
  const seasonNumber = Number(incoming?.seasonNumber);
  const episodeNumber = Number(incoming?.episodeNumber);
  if (!Number.isInteger(seasonNumber) || seasonNumber < 1 || !Number.isInteger(episodeNumber) || episodeNumber < 1) return next;
  let season = next.find((item) => Number(item.seasonNumber) === seasonNumber);
  if (!season) {
    season = { seasonNumber, episodes: [] };
    next.push(season);
  }
  const index = season.episodes.findIndex((episode) => Number(episode.episodeNumber) === episodeNumber);
  if (index >= 0) season.episodes[index] = { ...season.episodes[index], ...incoming, seasonNumber, episodeNumber };
  else season.episodes.push({ ...incoming, seasonNumber, episodeNumber });
  season.episodes.sort((a, b) => Number(a.episodeNumber) - Number(b.episodeNumber));
  next.sort((a, b) => Number(a.seasonNumber) - Number(b.seasonNumber));
  return next;
}

export function seriesEpisodeStats(item) {
  const episodes = (item?.seasons ?? []).flatMap((season) => season?.episodes ?? []);
  const ready = episodes.filter((episode) => episode.status === 'ready' && isAllowedPlaybackUrl(episode.directUrl)).length;
  return { total: episodes.length, ready, failed: episodes.length - ready };
}

export function isReadyResult(item) {
  if (item?.kind === 'series' || item?.deeplexType === 'tv') {
    const stats = seriesEpisodeStats(item);
    return item.status === 'ready' && stats.total > 0 && stats.failed === 0;
  }
  return item?.status === 'ready' && isAllowedPlaybackUrl(item.directUrl);
}

export function readySourceCount(items) {
  return (Array.isArray(items) ? items : []).reduce((total, item) => {
    if (item?.kind === 'series' || item?.deeplexType === 'tv') return total + seriesEpisodeStats(item).ready;
    return total + Number(item?.status === 'ready' && isAllowedPlaybackUrl(item.directUrl));
  }, 0);
}

export function exportPayload(state) {
  const items = (state?.items ?? []).filter((item) => item && item.title);
  const series = items.filter((item) => item.kind === 'series' || item.deeplexType === 'tv');
  return {
    version: 2,
    provider: 'deeplex',
    generatedAt: new Date().toISOString(),
    collectionUrl: state?.collectionUrl ?? DEFAULT_COLLECTION_URL,
    requested: Number(state?.limit) || items.length,
    ready: readySourceCount(items),
    readyTitles: items.filter((item) => item.status === 'ready').length,
    readyEpisodes: series.reduce((total, item) => total + seriesEpisodeStats(item).ready, 0),
    items,
  };
}

export function progressPercent(done, total) {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((Number(done || 0) / total) * 100)));
}
