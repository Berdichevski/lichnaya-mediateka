'use client';

/* eslint-disable @next/next/no-img-element */
import { useState } from 'react';

export default function PosterImage({ src, className = '', eager = false }: { src?: string | null; className?: string; eager?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || src === failed) return null;
  return <img className={`poster-image ${className}`} src={src} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async" onError={() => setFailed(src)} />;
}
