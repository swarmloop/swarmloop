import { BUSY_LIMIT_MS, waitWithinLimit, type WaitingPage } from './busy-marks';
import { atSize, type PageSize } from './page-size';
import type { WaitBudget } from './wait-budget';

/**
 * Reads the boxes of the page's landmarks, waits two animation frames, reads them again and tells whether they are the
 * same. Runs in the page, so it is self-contained.
 */
export async function landmarksStill(): Promise<boolean> {
  const boxes = (): string =>
    JSON.stringify(
      [
        ...document.querySelectorAll(
          'header, nav, main, aside, footer, [role="banner"], [role="navigation"], [role="main"], [role="complementary"], [role="contentinfo"], [role="region"], [role="search"], [role="form"]',
        ),
      ].map((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return [x, y, width, height];
      }),
    );
  const before = boxes();
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  return boxes() === before;
}

/** The layout line when the boxes of the page's landmarks still move after the limit, or null. */
export function layoutFailure(page: WaitingPage, size?: PageSize, budget?: WaitBudget): Promise<string | null> {
  return waitWithinLimit(
    page,
    landmarksStill,
    `the page's layout still moves after ${BUSY_LIMIT_MS / 1000} s${atSize(size)}`,
    budget,
  );
}
