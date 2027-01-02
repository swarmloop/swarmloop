import { describe, expect, it } from 'vitest';
import { heldTitlePosition } from './held-title-position';

const window = { width: 1000, height: 800 };
const size = { width: 200, height: 40 };

const overlaps = (
  at: { left: number; top: number },
  place: { left: number; top: number; right: number; bottom: number },
) =>
  at.left < place.right &&
  at.left + size.width > place.left &&
  at.top < place.bottom &&
  at.top + size.height > place.top;

describe('heldTitlePosition', () => {
  it('sits above the pointer and above the place it is over', () => {
    const place = { left: 300, top: 300, right: 500, bottom: 340 };
    const at = heldTitlePosition({ x: 400, y: 320 }, place, size, window);

    expect(at.top + size.height).toBeLessThanOrEqual(place.top);
    expect(overlaps(at, place)).toBe(false);
  });

  it('goes beside a place at the top edge, and below it when there is no room beside', () => {
    const top = { left: 100, top: 10, right: 400, bottom: 50 };
    expect(overlaps(heldTitlePosition({ x: 200, y: 30 }, top, size, window), top)).toBe(false);

    const wide = { left: 4, top: 10, right: 996, bottom: 50 };
    const below = heldTitlePosition({ x: 200, y: 30 }, wide, size, window);
    expect(below.top).toBeGreaterThanOrEqual(wide.bottom);
    expect(overlaps(below, wide)).toBe(false);
  });

  it('stays inside the window', () => {
    const at = heldTitlePosition({ x: 990, y: 400 }, null, size, window);

    expect(at.left + size.width).toBeLessThanOrEqual(window.width);
  });
});
