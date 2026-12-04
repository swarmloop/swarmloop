import { expect, test as base, type Browser } from '@playwright/test';
import { collectApiAnswers, failedAnswers } from '../../test/api-answers.spec-helpers';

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

test('the settings page shows its Agents section', async ({ page }) => {
  const responses = collectApiAnswers(page);
  await page.goto('/settings');
  await expect(page.getByRole('button', { name: 'Agents' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'main' }).first()).toBeVisible();
  expect(await failedAnswers(responses)).toEqual([]);
});
