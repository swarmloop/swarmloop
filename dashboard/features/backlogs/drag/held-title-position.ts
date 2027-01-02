/** A rectangle in window coordinates. */
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Size {
  width: number;
  height: number;
}

const EDGE = 8;
const GAP = 16;

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(value, high));

/**
 * Where the held title sits, as its top left corner. It is above the pointer and above the marked place; with no room
 * above it goes beside the place, and with no room beside, below it. It is never placed over the marked place.
 */
export function heldTitlePosition(
  pointer: { x: number; y: number },
  place: Box | null,
  size: Size,
  window: Size,
): { left: number; top: number } {
  const centred = clamp(pointer.x - size.width / 2, EDGE, Math.max(EDGE, window.width - size.width - EDGE));
  const line = Math.min(pointer.y, place?.top ?? pointer.y) - GAP;
  if (line - size.height >= EDGE) return { left: centred, top: line - size.height };
  if (place !== null) {
    const vertical = clamp(place.top, EDGE, Math.max(EDGE, window.height - size.height - EDGE));
    if (place.right + GAP + size.width <= window.width - EDGE) return { left: place.right + GAP, top: vertical };
    if (place.left - GAP - size.width >= EDGE) return { left: place.left - GAP - size.width, top: vertical };
  }
  return { left: centred, top: Math.max(pointer.y, place?.bottom ?? pointer.y) + GAP };
}
