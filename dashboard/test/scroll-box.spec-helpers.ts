import type { JSHandle, Locator, Page } from '@playwright/test';

/** The nearest ancestor of an element that scrolls on its own: its overflow is auto or scroll and it has more to show. */
export function scrollBoxOf(locator: Locator): Promise<JSHandle<HTMLElement>> {
  return locator.evaluateHandle((element) => {
    for (let box = element.parentElement; box !== null; box = box.parentElement) {
      const { overflowY } = getComputedStyle(box);
      if ((overflowY === 'auto' || overflowY === 'scroll') && box.scrollHeight > box.clientHeight) return box;
    }
    throw new Error('The element has no ancestor that scrolls');
  });
}

export function scrollBoxToEnd(box: JSHandle<HTMLElement>): Promise<void> {
  return box.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
}

export function boxScrollTop(box: JSHandle<HTMLElement>): Promise<number> {
  return box.evaluate((element) => element.scrollTop);
}

export function scrollWindowToEnd(page: Page): Promise<void> {
  return page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
}

export function windowScrollTop(page: Page): Promise<number> {
  return page.evaluate(() => window.scrollY);
}
