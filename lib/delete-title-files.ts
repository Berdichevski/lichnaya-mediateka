// All targets come from server-owned records for one locked title, never from
// a client-provided file key or bucket-wide deletion prefix.
export async function deleteTitleFiles(bucket: Pick<R2Bucket, 'list' | 'delete'>, exactKeys: string[], prefixes: string[]) {
  if (prefixes.some((prefix) => !/^(?:posters|subtitles(?:\/jobs)?)\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/$/i.test(prefix))) throw new Error('Unsafe title storage prefix');
  if (exactKeys.some((key) => typeof key !== 'string' || !key || !/^(?:media|posters|subtitles)\/.+/.test(key))) throw new Error('Unsafe title storage key');
  const keys = [...new Set(exactKeys)];
  for (let offset = 0; offset < keys.length; offset += 500) await bucket.delete(keys.slice(offset, offset + 500));
  for (const prefix of new Set(prefixes)) {
    let cursor: string | undefined;
    const cursors = new Set<string>();
    const objects: string[] = [];
    for (let pageNumber = 0; ; pageNumber++) {
      if (pageNumber >= 100) throw new Error('Title storage listing exceeded the request budget');
      const page = await bucket.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
      for (const object of page.objects) {
        if (!object.key.startsWith(prefix)) throw new Error('Storage returned a key outside the selected title');
        objects.push(object.key);
      }
      if (!page.truncated) break;
      if (!page.cursor || cursors.has(page.cursor)) throw new Error('Title storage listing did not advance');
      cursors.add(page.cursor);
      cursor = page.cursor;
    }
    // Finish listing before deleting so pagination cannot skip objects.
    for (let offset = 0; offset < objects.length; offset += 500) await bucket.delete(objects.slice(offset, offset + 500));
  }
}
