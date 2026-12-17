export type EpisodeName = { seasonNumber: number; episodeNumber: number; name: string };
const MAX_EPISODE_NAMES = 10000;
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const number = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 10000 ? value : null;

function decodeHtml(value: string) {
  const entities: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—', laquo: '«', raquo: '»', hellip: '…' };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (!entity.startsWith('#')) return entities[entity.toLowerCase()] ?? match;
    const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
}

function nameText(value: unknown) {
  if (typeof value !== 'string') return '';
  const name = value.replace(/\s+/g, ' ').trim();
  return name.length <= 300 ? name : '';
}

function collection() {
  const names = new Map<string, EpisodeName>();
  return {
    add(season: unknown, episode: unknown, title: unknown) {
      const seasonNumber = number(season), episodeNumber = number(episode), name = nameText(title);
      if (!seasonNumber || !episodeNumber || !name || names.size >= MAX_EPISODE_NAMES) return;
      const key = `${seasonNumber}:${episodeNumber}`;
      if (!names.has(key)) names.set(key, { seasonNumber, episodeNumber, name });
    },
    result() { return [...names.values()].sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber); },
  };
}

// Documented /api/v2.2/films/{id}/seasons response. Never use array order
// as the episode number: sources may omit unaired or unnamed episodes.
export function parseKinopoiskSeasons(value: unknown): EpisodeName[] {
  const output = collection();
  const items = record(value).items;
  if (!Array.isArray(items)) return [];
  for (const item of items.slice(0, 1000)) {
    const season = record(item);
    if (!Array.isArray(season.episodes)) continue;
    for (const entry of season.episodes.slice(0, MAX_EPISODE_NAMES)) {
      const episode = record(entry);
      if (episode.seasonNumber != null && episode.seasonNumber !== season.number) continue;
      output.add(episode.seasonNumber ?? season.number, episode.episodeNumber, nameText(episode.nameRu) || nameText(episode.nameEn));
    }
  }
  return output.result();
}

// MyShows returns an ID-keyed object, not an ordered list. Exclude specials
// rather than letting them shift the numbering of the regular episodes.
export function parseMyshowsEpisodes(value: unknown, showId: number): EpisodeName[] {
  const output = collection();
  const episodes = Array.isArray(value) ? value : Object.values(record(value));
  for (const entry of episodes.slice(0, MAX_EPISODE_NAMES)) {
    const episode = record(entry);
    if (episode.showId !== showId || episode.isSpecial === true) continue;
    output.add(episode.seasonNumber, episode.episodeNumber, typeof episode.title === 'string' ? decodeHtml(episode.title) : null);
  }
  return output.result();
}

export function parseKinopoiskEpisodePage(html: string): EpisodeName[] {
  if (html.length > 2 * 1024 ** 2) return [];
  const output = collection();
  // Parse data only; never execute scripts or rely on hydration globals.
  const visit = (value: unknown, season: number | null = null, depth = 0) => {
    if (depth > 15) return;
    if (Array.isArray(value)) { value.slice(0, MAX_EPISODE_NAMES).forEach((entry) => visit(entry, season, depth + 1)); return; }
    const item = record(value);
    const type = String(item['@type'] ?? '');
    const ownSeason = type.includes('TVSeason') ? number(item.seasonNumber) : season;
    if (type.includes('TVEpisode')) output.add(number(record(item.partOfSeason).seasonNumber) ?? ownSeason, item.episodeNumber, item.name);
    for (const key of ['@graph', 'itemListElement', 'item', 'containsSeason', 'hasPart', 'episode', 'episodes']) if (item[key]) visit(item[key], ownSeason, depth + 1);
  };
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(match[1])); } catch { /* Continue to the visible list. */ }
  }
  const lines = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/?(?:div|p|h[1-6]|li|tr|td|section|article|br)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '')
    .split(/\r?\n/).map((line) => decodeHtml(line).replace(/\s+/g, ' ').trim()).filter(Boolean);
  let season: number | null = null;
  let episode: number | null = null;
  for (const line of lines) {
    const seasonHeading = line.match(/^Сезон\s+(\d+)(?:\s*[:·—–-].*)?$/i);
    if (seasonHeading) { season = number(Number(seasonHeading[1])); episode = null; continue; }
    const episodeHeading = line.match(/^(?:Эпизод|Серия)\s+(\d+)$/i);
    if (episodeHeading) { episode = number(Number(episodeHeading[1])); continue; }
    if (season && episode) {
      // An unnamed episode is often followed immediately by a date or dash.
      const dateOrPlaceholder = /^(?:\d{1,2}\s+)?(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?:\s|$)|^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$|^\d{4}(?:,|$)|^[—–-]+$|^нет (?:названия|данных)/i.test(line);
      if (!dateOrPlaceholder) output.add(season, episode, line);
      episode = null;
    }
  }
  return output.result();
}

export function episodeNameAt(names: EpisodeName[], seasonNumber: number, episodeNumber: number) {
  return names.find((entry) => entry.seasonNumber === seasonNumber && entry.episodeNumber === episodeNumber)?.name;
}

export function fillMissingEpisodeNames<T extends { seasonNumber: number; episodeNumber: number; episodeTitle: string }>(episodes: T[], names: EpisodeName[]) {
  let count = 0;
  const filled = episodes.map((episode) => {
    const name = episodeNameAt(names, episode.seasonNumber, episode.episodeNumber);
    const current = episode.episodeTitle.trim();
    if (!name || (current && !/^(?:серия|эпизод)\s+\d+$/i.test(current)) || current === name) return episode;
    count += 1;
    return { ...episode, episodeTitle: name };
  });
  return { episodes: filled, count };
}
