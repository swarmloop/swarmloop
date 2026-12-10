'use client';

import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';

/** The page and its content as they were when the hold began. */
interface Held {
  page: number;
  content: number;
}

const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End']);

/**
 * Keeps the page as tall as it was while the page that replaces it loads, so the browser does not clamp the window
 * scroll to the short loading state. The hold ends when the content is as tall as it was, at the person's own scroll
 * (wheel, touch, a scroll key), at a window resize, and on unmount.
 */
export function usePageHold(): { contentRef: RefObject<HTMLDivElement | null>; minHeight: string; hold: () => void } {
  const contentRef = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<Held | null>(null);

  // A second hold while one is on keeps the first: the page is already as tall as it was.
  const hold = useCallback(
    () =>
      setHeld(
        (before) =>
          before ?? { page: document.documentElement.scrollHeight, content: contentRef.current?.offsetHeight ?? 0 },
      ),
    [],
  );

  useEffect(() => {
    if (held === null) return;
    const release = (): void => setHeld(null);
    const onKey = (event: KeyboardEvent): void => {
      if (SCROLL_KEYS.has(event.key)) release();
    };
    const content = contentRef.current;
    let observer: ResizeObserver | undefined;
    if (content && typeof ResizeObserver !== 'undefined') {
      // The first call reports the content as it is now, before the next page replaces it.
      let first = true;
      observer = new ResizeObserver(() => {
        if (first) {
          first = false;
        } else if (content.offsetHeight >= held.content) {
          release();
        }
      });
      observer.observe(content);
    }
    window.addEventListener('wheel', release, { passive: true });
    window.addEventListener('touchmove', release, { passive: true });
    window.addEventListener('resize', release);
    window.addEventListener('keydown', onKey);
    return () => {
      observer?.disconnect();
      window.removeEventListener('wheel', release);
      window.removeEventListener('touchmove', release);
      window.removeEventListener('resize', release);
      window.removeEventListener('keydown', onKey);
    };
  }, [held]);

  return { contentRef, minHeight: held === null ? '100vh' : `${held.page}px`, hold };
}
