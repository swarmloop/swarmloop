import { expect, test as base, type Browser } from '@playwright/test';
import { collectApiAnswers, failedAnswers } from '../test/api-answers.spec-helpers';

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
  const responses = collectApiAnswers(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(await failedAnswers(responses)).toEqual([]);
});
