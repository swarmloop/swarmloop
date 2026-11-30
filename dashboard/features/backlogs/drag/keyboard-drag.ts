/** Where a keyboard drag stands: nothing held, or a row picked up at `from` and now at `index`. */
export type KeyboardDrag = { held: false } | { held: true; from: number; index: number };

export const IDLE: KeyboardDrag = { held: false };

interface KeyboardStep {
  drag: KeyboardDrag;
  /** The index to drop at, set only when the key dropped the row somewhere new. */
  dropAt: number | null;
}

/**
 * One key of a keyboard drag: Space picks the row up, ArrowUp and ArrowDown move it inside its group,
 * Space drops it and Escape puts it back. Returns null for a key the drag does not use.
 */
export function keyboardDrag(
  drag: KeyboardDrag,
  key: string,
  at: { index: number; count: number },
): KeyboardStep | null {
  if (!drag.held) {
    return key === ' ' ? { drag: { held: true, from: at.index, index: at.index }, dropAt: null } : null;
  }
  if (key === 'Escape') {
    return { drag: IDLE, dropAt: null };
  }
  if (key === ' ') {
    return { drag: IDLE, dropAt: drag.index === drag.from ? null : drag.index };
  }
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    const index = Math.min(Math.max(drag.index + (key === 'ArrowDown' ? 1 : -1), 0), at.count - 1);
    return { drag: { ...drag, index }, dropAt: null };
  }
  return null;
}
