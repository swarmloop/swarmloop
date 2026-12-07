import { test as base, type Browser, type BrowserContext, type Page } from '@playwright/test';

// The renderer's browser is shared by every worker, and in a swarmloop browser check so is its one context: disposing that
// context closes the other workers' pages. So a worker attaches once and never closes the browser or the context, and a
// test closes only the page it opened.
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
      const page = await context.newPage();
      await use(page);
      await page.close();
    },
    { scope: 'test' },
  ],
});
