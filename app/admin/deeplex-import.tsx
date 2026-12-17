'use client';

import { useRef, useState } from 'react';

type ImportRecord = Record<string, unknown>;
type ImportFile = { items?: unknown; source?: unknown };

export default function DeeplexImport() {
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<ImportRecord[]>([]);
  const [fileName, setFileName] = useState('');
  const [done, setDone] = useState(0);
  const [created, setCreated] = useState(0);
  const [updated, setUpdated] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  const [warnings, setWarnings] = useState(0);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');

  async function selectFile(file?: File) {
    setItems([]); setFileName(''); setDone(0); setCreated(0); setUpdated(0); setFailed([]); setWarnings(0); setError('');
    if (!file) return;
    if (file.size > 512 * 1024) { setError('Файл слишком большой. Максимум — 512 КБ.'); return; }
    try {
      const parsed = JSON.parse(await file.text()) as ImportFile;
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items) || !parsed.items.length || parsed.items.length > 250) throw new Error();
      const records = parsed.items.filter((item): item is ImportRecord => Boolean(item && typeof item === 'object' && !Array.isArray(item)));
      if (records.length !== parsed.items.length) throw new Error();
      setItems(records); setFileName(file.name);
    } catch { setError('Это не поддерживаемый экспорт Deeplex.'); }
  }

  async function start() {
    if (running || !items.length) return;
    setRunning(true); setDone(0); setCreated(0); setUpdated(0); setFailed([]); setWarnings(0); setError('');
    let cursor = 0;
    let completed = 0;
    let createdCount = 0;
    let updatedCount = 0;
    let warningCount = 0;
    const failures: string[] = [];

    async function worker() {
      for (;;) {
        const index = cursor++;
        if (index >= items.length) return;
        const item = items[index];
        try {
          const response = await fetch('/api/admin/deeplex-import', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ item }),
          });
          const body = await response.json() as { action?: 'created' | 'updated'; warning?: string | null; error?: string };
          if (!response.ok || !body.action) throw new Error(body.error || 'Ошибка импорта.');
          if (body.action === 'created') createdCount += 1; else updatedCount += 1;
          if (body.warning) warningCount += 1;
        } catch (failure) {
          const name = typeof item.title === 'string' ? item.title : `Строка ${index + 1}`;
          failures.push(`${name}: ${failure instanceof Error ? failure.message : 'ошибка импорта'}`);
        } finally {
          completed += 1;
          setDone(completed); setCreated(createdCount); setUpdated(updatedCount); setWarnings(warningCount); setFailed([...failures]);
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(3, items.length) }, () => worker()));
    setRunning(false);
    window.dispatchEvent(new Event('renflix:catalog-changed'));
  }

  const percent = items.length ? Math.round(done / items.length * 100) : 0;
  return <section id="admin-import" className="admin-panel admin-import-panel">
    <div className="admin-panel-heading"><div><h2>Импорт Deeplex</h2><p className="admin-muted">Добавляет фильмы и серии, обложки, рейтинг и доступные метаданные из официального JSON-экспорта.</p></div></div>
    <div className="admin-import-controls">
      <input ref={input} className="sr-only" type="file" accept="application/json,.json" disabled={running} onChange={(event) => void selectFile(event.target.files?.[0])} />
      <button className="secondary-button" type="button" disabled={running} onClick={() => input.current?.click()}>{fileName || 'Выбрать JSON'}</button>
      <button className="primary-button" type="button" disabled={running || !items.length} onClick={() => void start()}>{running ? `Импортируем ${done} из ${items.length}` : `Добавить ${items.length || 0} записей`}</button>
    </div>
    {items.length > 0 && <div className="admin-import-progress" aria-live="polite">
      <div className="admin-import-track" role="progressbar" aria-label="Прогресс импорта" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><span style={{ width: `${percent}%` }} /></div>
      <p>{done} из {items.length} · добавлено {created} · обновлено {updated} · ошибок {failed.length}{warnings ? ` · без обложки ${warnings}` : ''}</p>
    </div>}
    {error && <p className="admin-error" role="alert">{error}</p>}
    {failed.length > 0 && <details className="admin-import-errors"><summary>Показать ошибки ({failed.length})</summary><ul>{failed.slice(0, 30).map((message, index) => <li key={`${index}-${message}`}>{message}</li>)}</ul></details>}
  </section>;
}
