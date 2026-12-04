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

test('the run page shows its steps and the events of a step', async ({ page }) => {
  const responses = collectApiAnswers(page);
  await page.goto('/runs/run-working');
  for (const step of ['requirements', 'implement', 'checks', 'report']) {
    await expect(page.getByText(step, { exact: true }).first()).toBeVisible();
  }
  await page.getByText('implement', { exact: true }).first().click();
  await expect(page.getByText('npm').first()).toBeVisible();
  await expect(page.getByText('The plan is ready and implement is working on it.')).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  expect(await failedAnswers(responses)).toEqual([]);
});
