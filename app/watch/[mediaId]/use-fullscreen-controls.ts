'use client';

import { type RefObject, useEffect, useState } from 'react';
import { createIdleControls } from '@/lib/idle-controls';

export function useFullscreenControls(frameRef: RefObject<HTMLDivElement | null>) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let fullscreen = false;
    let pointerDown = false;
    let keyboardMode = false;
    const controls = () => frame.querySelector('.player-controls');
    const idle = createIdleControls({
      onVisible: setVisible,
      canHide: () => {
        const focused = document.activeElement;
        return !pointerDown && !(controls()?.contains(focused) && (keyboardMode || focused?.tagName === 'SELECT'));
      },
    });
    const onFullscreen = () => {
      const managedFullscreen = frame.classList.contains('player-pseudo-fullscreen');
      fullscreen = document.fullscreenElement === frame || managedFullscreen;
      pointerDown = false;
      if (fullscreen) { frame.scrollTop = 0; frame.scrollLeft = 0; }
      document.documentElement.classList.toggle('player-fullscreen-active', managedFullscreen);
      document.body.classList.toggle('player-fullscreen-active', managedFullscreen);
      idle.setEnabled(fullscreen);
    };
    const onScroll = () => {
      if (!fullscreen || (!frame.scrollTop && !frame.scrollLeft)) return;
      frame.scrollTop = 0;
      frame.scrollLeft = 0;
    };
    const pinToFullscreenViewport = () => {
      if (!frame.classList.contains('player-pseudo-fullscreen')) return;
      frame.scrollTop = 0;
      frame.scrollLeft = 0;
    };
    const onWheel = (event: WheelEvent) => {
      if (fullscreen) event.preventDefault();
    };
    const onMove = () => { if (fullscreen) { keyboardMode = false; idle.activity(); } };
    const onDown = () => { if (fullscreen) { pointerDown = true; keyboardMode = false; idle.activity(); } };
    const onUp = () => { if (fullscreen) { pointerDown = false; idle.activity(); } };
    const onKey = (event: KeyboardEvent) => {
      if (!fullscreen) return;
      if (event.key === 'Escape' && frame.classList.contains('player-pseudo-fullscreen')) {
        event.preventDefault();
        frame.classList.remove('player-pseudo-fullscreen');
        onFullscreen();
        return;
      }
      keyboardMode = true;
      idle.activity();
    };
    const onFocus = () => { if (fullscreen) idle.activity(); };
    const onChange = (event: Event) => {
      if (!fullscreen) return;
      pointerDown = false;
      // Close pointer-operated native selects without stealing keyboard focus.
      if (!keyboardMode && event.target instanceof HTMLSelectElement) event.target.blur();
      idle.activity();
    };
    document.addEventListener('fullscreenchange', onFullscreen);
    frame.addEventListener('renflix:fullscreenchange', onFullscreen);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
    frame.addEventListener('pointermove', onMove);
    frame.addEventListener('pointerdown', onDown);
    frame.addEventListener('focusin', onFocus);
    frame.addEventListener('focusout', onFocus);
    frame.addEventListener('change', onChange);
    frame.addEventListener('scroll', onScroll);
    frame.addEventListener('wheel', onWheel, { passive: false });
    window.visualViewport?.addEventListener('resize', pinToFullscreenViewport);
    window.visualViewport?.addEventListener('scroll', pinToFullscreenViewport);
    onFullscreen();
    return () => {
      idle.dispose();
      document.documentElement.classList.remove('player-fullscreen-active');
      document.body.classList.remove('player-fullscreen-active');
      frame.classList.remove('player-pseudo-fullscreen');
      document.removeEventListener('fullscreenchange', onFullscreen);
      frame.removeEventListener('renflix:fullscreenchange', onFullscreen);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      frame.removeEventListener('pointermove', onMove);
      frame.removeEventListener('pointerdown', onDown);
      frame.removeEventListener('focusin', onFocus);
      frame.removeEventListener('focusout', onFocus);
      frame.removeEventListener('change', onChange);
      frame.removeEventListener('scroll', onScroll);
      frame.removeEventListener('wheel', onWheel);
      window.visualViewport?.removeEventListener('resize', pinToFullscreenViewport);
      window.visualViewport?.removeEventListener('scroll', pinToFullscreenViewport);
    };
  }, [frameRef]);
  return visible;
}
