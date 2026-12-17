export type VideoRange = { start: number; end: number };
export const VIDEO_RESPONSE_CHUNK_BYTES = 8 * 1024 ** 2;

export function parseVideoRange(value: string | null, size: number): VideoRange | null | 'invalid' {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match || (!match[1] && !match[2]) || size < 1) return 'invalid';
  const suffix = !match[1];
  const first = Number(match[1]);
  const last = Number(match[2]);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || (suffix && last <= 0)) return 'invalid';
  const start = suffix ? Math.max(0, size - last) : first;
  const end = suffix || !match[2] ? size - 1 : Math.min(last, size - 1);
  return start >= size || end < start ? 'invalid' : { start, end };
}

/**
 * Workers must not proxy an unbounded multi-gigabyte R2 body. WebKit commonly
 * asks for the rest of a movie in one Range request, so answer it in bounded
 * partial responses and let the media element request the next piece.
 */
export function boundedVideoRange(value: string | null, size: number, forceInitial = false, maxBytes = VIDEO_RESPONSE_CHUNK_BYTES): VideoRange | null | 'invalid' {
  const parsed = parseVideoRange(value, size);
  if (parsed === 'invalid') return parsed;
  if (!parsed) return forceInitial && size > 0 ? { start: 0, end: Math.min(size - 1, maxBytes - 1) } : null;
  if (parsed.end - parsed.start + 1 <= maxBytes) return parsed;
  // A suffix range is a request for the tail of the object. Preserve that
  // intent while bounding it; all other ranges continue from their start.
  if (/^bytes=-\d+$/.test(value?.trim() ?? '')) return { start: parsed.end - maxBytes + 1, end: parsed.end };
  return { start: parsed.start, end: parsed.start + maxBytes - 1 };
}

export function bufferedPercentages(ranges: { length: number; start(index: number): number; end(index: number): number }, duration: number) {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const result: Array<{ start: number; width: number }> = [];
  for (let index = 0; index < ranges.length; index += 1) {
    const start = Math.max(0, Math.min(100, ranges.start(index) / duration * 100));
    const end = Math.max(start, Math.min(100, ranges.end(index) / duration * 100));
    if (end > start) result.push({ start, width: end - start });
  }
  return result;
}
