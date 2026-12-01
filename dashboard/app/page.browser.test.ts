import { expect, test as base, type Browser } from '@playwright/test';

const test = base.extend<object, { browser: Browser }>({
  browser: [
    async ({ playwright }, use) => {
      const browser = await playwright.chromium.connectOverCDP(process.env.SWARMLOOP_CDP_URL ?? '');
      await use(browser);
      await browser.close();
    },
    { scope: 'worker' },
  ],
});

test('the overview page shows its heading', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
});
