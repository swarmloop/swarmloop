'use client';

import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';

/** The page, its content and the window scroll as they were when the hold began. */
interface Held {
  page: number;
  content: number;
  scroll: number;
}

/**
 * Keeps the page as tall as it was while the page that replaces it loads, so the browser does not clamp the window
 * scroll to the short loading state. The hold ends when the content is as tall as it was, when the page scrolls from
 * where it was by any input (wheel, touch, keyboard, scrollbar), at a wheel or touch move, at a window resize, and on
 * unmount.
 */
export function usePageHold(): { contentRef: RefObject<HTMLDivElement | null>; minHeight: string; hold: () => void } {
  const contentRef = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<Held | null>(null);

  // A second hold while one is on keeps the first: the page is already as tall as it was.
  const hold = useCallback(
    () =>
      setHeld(
        (before) =>
          before ?? {
            page: document.documentElement.scrollHeight,
            content: contentRef.current?.offsetHeight ?? 0,
            scroll: window.scrollY,
          },
      ),
    [],
  );

  useEffect(() => {
    if (held === null) return;
    const release = (): void => setHeld(null);
    // A pick never moves the page, so a window scroll away from the held position is the person's own.
    const onScroll = (): void => {
      if (window.scrollY !== held.scroll) release();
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
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer?.disconnect();
      window.removeEventListener('wheel', release);
      window.removeEventListener('touchmove', release);
      window.removeEventListener('resize', release);
      window.removeEventListener('scroll', onScroll);
    };
  }, [held]);

  return { contentRef, minHeight: held === null ? '100vh' : `${held.page}px`, hold };
}
