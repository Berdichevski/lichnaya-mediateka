'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

export default function ActivityHeartbeat() {
  const pathname = usePathname();
  useEffect(() => {
    const section = pathname?.split('/')[1] || 'catalog';
    if (!['catalog', 'title', 'watch', 'studio', 'profile', 'uploads', 'admin'].includes(section)) return;
    let stopped = false;
    let busy = false;
    let lastSent = 0;
    const controller = new AbortController();
    async function ping() {
      if (stopped || busy || document.visibilityState !== 'visible' || Date.now() - lastSent < 30_000) return;
      busy = true; lastSent = Date.now();
      try {
        const response = await fetch('/api/activity', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ surface: section }), signal: controller.signal });
        if (response.status === 401 || response.status === 403) stopped = true;
      } catch { /* Analytics must not interrupt playback or navigation. */ }
      finally { busy = false; }
    }
    void ping();
    const timer = window.setInterval(() => void ping(), 60_000);
    const visible = () => void ping();
    document.addEventListener('visibilitychange', visible);
    return () => { stopped = true; controller.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [pathname]);
  return null;
}
