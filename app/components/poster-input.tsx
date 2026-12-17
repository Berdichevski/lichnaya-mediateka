'use client';

/* eslint-disable @next/next/no-img-element */
import { useEffect, useRef, useState } from 'react';
import { POSTER_ACCEPT, validatePoster } from '@/lib/poster-files';

export default function PosterInput({ file, currentUrl, removed = false, disabled = false, onChange, onRemove }: {
  file: File | null; currentUrl?: string | null; removed?: boolean; disabled?: boolean;
  onChange: (file: File) => void; onRemove: () => void;
}) {
  const imageRef = useRef<HTMLImageElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    if (imageRef.current) imageRef.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const hasPoster = Boolean(file || (!removed && currentUrl));
  return <div className="poster-input">
    <label className={`file-drop poster-drop ${hasPoster ? 'has-poster' : ''}`}>
      {hasPoster && <img ref={imageRef} src={file ? undefined : currentUrl ?? undefined} alt="Предпросмотр обложки" onLoad={() => setError('')} onError={() => setError('Картинка не открылась. Выберите другой файл или попробуйте ещё раз.')} />}
      <input aria-label="Выбрать обложку" type="file" accept={POSTER_ACCEPT} disabled={disabled} onChange={async (event) => {
        const selected = event.target.files?.[0];
        event.target.value = '';
        if (!selected) return;
        try { await validatePoster(selected); onChange(selected); setError(''); }
        catch (err) { setError(err instanceof Error ? err.message : 'Не удалось прочитать картинку.'); }
      }} />
      <span className="poster-drop-label"><b>{hasPoster ? 'Изменить обложку' : 'Добавить обложку'}</b><small>JPG, PNG, WebP · до 8 МБ</small></span>
    </label>
    {(file || (!removed && currentUrl)) && <button type="button" className="text-button" disabled={disabled} onClick={() => { onRemove(); setError(''); }}>Убрать обложку</button>}
    {error && <p className="field-error" role="alert">{error}</p>}
  </div>;
}
