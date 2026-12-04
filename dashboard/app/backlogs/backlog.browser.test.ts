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

test('the backlog page shows the fixture tasks in several states', async ({ page }) => {
  const responses = collectApiAnswers(page);
  await page.goto('/backlogs/swarmloop');
  for (const title of ['Task f95', 'Task f121', 'Task f123', 'Task f133']) {
    await expect(page.getByText(title).first()).toBeVisible();
  }
  expect(await failedAnswers(responses)).toEqual([]);
});
