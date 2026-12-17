'use client';

import { useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { queueSnapshot, serverQueueSnapshot, subscribeQueue } from '@/lib/processing-queue';
import { isJobActive } from '@/lib/processing';
import ProcessingBadge from './processing-status';
import { qualityQueueServerSnapshot, qualityQueueSnapshot, subscribeQualityQueue } from '@/lib/quality-queue';

export default function QueueDock() {
  const pathname = usePathname();
  const jobs = useSyncExternalStore(subscribeQueue, queueSnapshot, serverQueueSnapshot);
  const qualities = useSyncExternalStore(subscribeQualityQueue, qualityQueueSnapshot, qualityQueueServerSnapshot);
  const active = jobs.filter((job) => isJobActive(job.state));
  const current = active.find((job) => job.state !== 'queued') ?? active[0];
  // The full queue is already visible here; hiding the dock doesn't stop processing.
  const quality = qualities.find(task => ['waiting', 'converting', 'uploading'].includes(task.state));
  if ((!current && !quality) || pathname?.replace(/\/+$/, '') === '/uploads') return null;
  return <aside className="queue-dock" aria-label="Фоновые загрузки">
    <Link href="/uploads" className="queue-dock-link"><span className="queue-dock-title">{current?.name ?? quality?.name}</span><span>{current ? `Загрузки (${active.length})` : 'Фоновое качество'} ↗</span></Link>
    {current ? <ProcessingBadge job={current} compact /> : quality && <div className="processing-status compact"><div className="processing-status-row"><span>{quality.detail}</span><b>{quality.percent == null ? '' : `${quality.percent}%`}</b></div><div className="processing-bar"><span style={{ width: `${quality.percent ?? 0}%` }} /></div></div>}
  </aside>;
}
