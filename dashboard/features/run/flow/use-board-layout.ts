'use client';

import type { RefObject } from 'react';
import { useEffect, useState } from 'react';
import type { FlowView } from '@contract/api';
import { withReport } from '../status/phases';
import type { BoardLayout, BoardSection } from './return-route';

/** Where the grid and each phase sit in the board, relative to its top left, with the steps each phase shows. */
function measure(root: HTMLElement, phases: FlowView['phases'], phone: boolean): BoardLayout | null {
  const board = root.getBoundingClientRect();
  const grid = root.querySelector('[data-phase-grid]');
  if (!grid || board.width === 0 || board.height === 0) return null;
  const sections = [...root.querySelectorAll<HTMLElement>('[data-phase]')].flatMap((element): BoardSection[] => {
    const phase = phases.find((one) => one.phase === element.dataset.phase);
    if (!phase) return [];
    const box = element.getBoundingClientRect();
    return [
      {
        phase: phase.phase,
        steps: withReport(phase.steps).map((step) => step.name),
        box: {
          left: box.left - board.left,
          right: box.right - board.left,
          top: box.top - board.top,
          bottom: box.bottom - board.top,
        },
      },
    ];
  });
  return { phone, width: board.width, gridTop: grid.getBoundingClientRect().top - board.top, sections };
}

/**
 * The layout of the board that the return lines are drawn on, measured again as the board resizes (at most once per
 * frame). Nothing is measured while the run has no return, and without ResizeObserver there is no layout.
 */
export function useBoardLayout(
  rootRef: RefObject<HTMLElement | null>,
  phases: FlowView['phases'],
  phone: boolean,
  count: number,
): BoardLayout | null {
  const [layout, setLayout] = useState<BoardLayout | null>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (count === 0 || !root || typeof ResizeObserver === 'undefined') return;
    const update = (): void => {
      const next = measure(root, phases, phone);
      setLayout((before) => (JSON.stringify(before) === JSON.stringify(next) ? before : next));
    };
    let frame = 0;
    const schedule = (): void => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    update();
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [rootRef, phases, phone, count]);
  return count === 0 ? null : layout;
}
