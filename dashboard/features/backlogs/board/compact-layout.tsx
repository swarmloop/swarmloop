import { createContext, useContext, useLayoutEffect, useState, type RefObject } from 'react';

/** The width a task row needs: its columns, the gaps between them and its padding. A narrower board shows cards. */
export const ROW_WIDTH = 860;

const CompactBoard = createContext(false);

/** Tells the rows below whether the board shows the two-line cards of a phone. */
export const CompactBoardProvider = CompactBoard.Provider;

/** Whether the board shows tasks as cards: on a phone, or when its own column is narrower than a row. */
export function useCompactBoard(): boolean {
  return useContext(CompactBoard);
}

/** The width of the element, null until the browser has measured it; null as well where it cannot measure. */
export function useWidthOf(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? null));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}
