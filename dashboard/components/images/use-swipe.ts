import { type TouchEvent, useRef } from 'react';

/** A move this many pixels sideways, and clearly more sideways than down, is a swipe. */
const SWIPE_MIN_PX = 50;
const SWIPE_SIDEWAYS_RATIO = 1.5;

/**
 * Touch handlers that call `onSwipe` with 1 for a swipe to the left (the next one) or -1 for a swipe to the right.
 * A vertical drag is no swipe, so it still scrolls.
 */
export function useSwipe(onSwipe: (direction: -1 | 1) => void): {
  onTouchStart: (event: TouchEvent) => void;
  onTouchEnd: (event: TouchEvent) => void;
} {
  const start = useRef<{ x: number; y: number } | null>(null);
  // A gesture that ever had more than one finger down (a pinch) is no swipe, until every finger is lifted.
  const pinched = useRef(false);
  return {
    onTouchStart: (event) => {
      const touch = event.touches[0];
      if (event.touches.length > 1) {
        pinched.current = true;
      }
      start.current = touch && !pinched.current ? { x: touch.clientX, y: touch.clientY } : null;
    },
    onTouchEnd: (event) => {
      if (event.touches.length > 0) {
        return;
      }
      const touch = event.changedTouches[0];
      const from = start.current;
      const wasPinch = pinched.current;
      start.current = null;
      pinched.current = false;
      if (!touch || !from || wasPinch) {
        return;
      }
      const sideways = touch.clientX - from.x;
      const down = touch.clientY - from.y;
      if (Math.abs(sideways) >= SWIPE_MIN_PX && Math.abs(sideways) > SWIPE_SIDEWAYS_RATIO * Math.abs(down)) {
        onSwipe(sideways < 0 ? 1 : -1);
      }
    },
  };
}
