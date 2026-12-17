'use client';

import { useEffect, useState } from 'react';
import { formatStorageBytes, type StorageUsage } from '@/lib/storage-usage';

export default function StorageCard() {
  const [storage, setStorage] = useState<StorageUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let disposed = false;
    let controller: AbortController | null = null;
    async function refresh() {
      if (document.visibilityState === 'hidden' || controller) return;
      controller = new AbortController();
      setBusy(true);
      try {
        const response = await fetch('/api/storage', { cache: 'no-store', signal: controller.signal });
        const body = await response.json() as { storage?: StorageUsage; error?: string };
        if (!response.ok || !body.storage) throw new Error(body.error || 'Не удалось получить данные хранилища.');
        if (!disposed) { setStorage(body.storage); setError(null); }
      } catch (failure) {
        if (!disposed) setError(failure instanceof Error ? failure.message : 'Не удалось получить данные хранилища.');
      } finally {
        controller = null;
        if (!disposed) setBusy(false);
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    const update = () => void refresh();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('renflix:catalog-changed', update);
    return () => {
      disposed = true;
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('renflix:catalog-changed', update);
    };
  }, [refreshKey]);

  const summary = storage
    ? formatStorageBytes(storage.usedBytes)
    : busy ? 'Считаем занятое место…' : 'Данные недоступны';
  const exactBytes = storage ? `${storage.usedBytes.toLocaleString('ru-RU')} байт` : undefined;

  return (
    <section className="storage-card" aria-labelledby="storage-heading">
      <div className="storage-heading">
        <div>
          <h2 id="storage-heading">Занято в RenFlix</h2>
          <p>Общее для всех профилей</p>
        </div>
        <button className="storage-refresh" type="button" disabled={busy} onClick={() => setRefreshKey((value) => value + 1)} aria-label="Обновить данные хранилища">↻</button>
      </div>
      <p className="storage-summary" title={exactBytes} aria-live="polite">{summary}</p>
      {error && <p className="storage-error" role="status">{error}{storage ? ' Показаны последние полученные данные.' : ''}</p>}
      {storage && <p className="storage-note">
        Видео, обложки и субтитры. Без незавершённых загрузок.
        <span>Обновлено <time dateTime={new Date(storage.checkedAt).toISOString()}>{new Date(storage.checkedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</time></span>
      </p>}
    </section>
  );
}
