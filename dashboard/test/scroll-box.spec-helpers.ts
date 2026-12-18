import type { Locator, Page } from '@playwright/test';

/** Where the scrolling box around an element stands, and where the window stands. */
interface ScrollOffsets {
  box: number;
  window: number;
}

/**
 * Reads the offsets of the nearest ancestor of the element that scrolls on its own (its overflow is auto or scroll and
 * it has more to show) and of the window, after scrolling both to their ends when asked to. It is one round trip to the
 * page: a test that reads and scrolls through several calls pays the busy machine's delay on each of them.
 */
function scrollOffsetsOf(locator: Locator, toEnd: boolean): Promise<ScrollOffsets> {
  return locator.evaluate((element, scrollToEnd) => {
    for (let box = element.parentElement; box !== null; box = box.parentElement) {
      const { overflowY } = getComputedStyle(box);
      if ((overflowY === 'auto' || overflowY === 'scroll') && box.scrollHeight > box.clientHeight) {
        if (scrollToEnd) {
          box.scrollTop = box.scrollHeight;
          window.scrollTo(0, document.documentElement.scrollHeight);
        }
        return { box: box.scrollTop, window: window.scrollY };
      }
    }
    throw new Error('The element has no ancestor that scrolls');
  }, toEnd);
}

/** Scrolls the box around the element and the window to their ends, and returns where they stand. */
export function scrollToEnd(locator: Locator): Promise<ScrollOffsets> {
  return scrollOffsetsOf(locator, true);
}

/** Where the box around the element and the window stand now. */
export function scrollOffsets(locator: Locator): Promise<ScrollOffsets> {
  return scrollOffsetsOf(locator, false);
}

export function scrollWindowToEnd(page: Page): Promise<void> {
  return page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
}

export function windowScrollTop(page: Page): Promise<number> {
  return page.evaluate(() => window.scrollY);
}
