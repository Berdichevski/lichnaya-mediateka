export type StorageUsage = {
  usedBytes: number;
  capacityBytes: number | null;
  availableBytes: number | null;
  percentUsed: number | null;
  objectCount: number;
  checkedAt: number;
};

export function storageCapacity(value?: string): number | null {
  if (!value || !/^\d+$/.test(value.trim())) return null;
  const bytes = Number(value.trim());
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

// List the actual objects, including retained covers and files not yet attached
// to a title. Catalog metadata or the original AVI size is not storage usage.
// R2's list API does not expose unfinished multipart parts or a capacity limit.
export async function readStorageUsage(bucket: Pick<R2Bucket, 'list'>, capacity?: string): Promise<StorageUsage> {
  let usedBytes = 0;
  let objectCount = 0;
  let cursor: string | undefined;
  const cursors = new Set<string>();

  for (let pageNumber = 0; pageNumber < 250; pageNumber++) {
    const page = await bucket.list({ limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const object of page.objects) {
      if (!Number.isSafeInteger(object.size) || object.size < 0 || !Number.isSafeInteger(usedBytes + object.size)) {
        throw new Error('Invalid storage object size');
      }
      usedBytes += object.size;
      objectCount++;
    }
    if (!page.truncated) {
      const capacityBytes = storageCapacity(capacity);
      return {
        usedBytes, objectCount, capacityBytes,
        availableBytes: capacityBytes === null ? null : Math.max(0, capacityBytes - usedBytes),
        percentUsed: capacityBytes === null ? null : Math.min(100, usedBytes / capacityBytes * 100),
        checkedAt: Date.now(),
      };
    }
    if (!page.cursor || cursors.has(page.cursor)) throw new Error('Storage listing did not advance');
    cursors.add(page.cursor);
    cursor = page.cursor;
  }
  // Never present a truncated subtotal as the size of the entire library.
  throw new Error('Storage listing exceeded the request budget');
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return '—';
  // Decimal units, like storage providers: 1 GB = 1,000,000,000 bytes.
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ', 'ПБ'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit++; }
  return `${value.toLocaleString('ru-RU', { maximumFractionDigits: unit ? 2 : 0 })} ${units[unit]}`;
}
