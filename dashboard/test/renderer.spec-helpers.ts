import { test as base, type Browser, type BrowserContext, type Page } from '@playwright/test';

// The renderer's browser is shared by every worker, and in a swarmloop browser check so is its one context, but each
// worker's connection sees only its own pages there, and disposing the context closes only that worker's pages. So a worker
// attaches once and never closes the browser or the context, and a test closes only the page it opened.
//
// Pages of one context open as tabs of one window, and only the tab in front is visible: a tab behind another is hidden, and
// a hidden tab runs no animation frames, so a click that waits for its element to stand still can wait on a frame that
// never comes. So every test works in a window of its own, a popup its first page opens, where its page is the one in front
// whatever the other workers' pages do.
async function openInWindowOfItsOwn(context: BrowserContext): Promise<Page> {
  const opener = await context.newPage();
  const [page] = await Promise.all([
    opener.waitForEvent('popup'),
    opener.evaluate(() => {
      window.open('about:blank', '_blank', 'popup');
    }),
  ]);
  await opener.close();
  return page;
}

export const test = base.extend<{ context: BrowserContext; page: Page }, { browser: Browser }>({
  browser: [
    async ({ playwright }, use) => {
      await use(await playwright.chromium.connectOverCDP(process.env.SWARMLOOP_CDP_URL ?? ''));
    },
    { scope: 'worker' },
  ],
  context: [
    async ({ browser, baseURL }, use) => {
      await use(await browser.newContext({ baseURL }));
    },
    { scope: 'test' },
  ],
  page: [
    async ({ context }, use) => {
      const page = await openInWindowOfItsOwn(context);
      await use(page);
      await page.close();
    },
    { scope: 'test' },
  ],
});
