import { expect } from '@playwright/test';
import { collectApiAnswers, failedAnswers } from '../test/api-answers.spec-helpers';
import { test } from '../test/renderer.spec-helpers';

test('the overview page shows its heading', async ({ page }) => {
  const responses = collectApiAnswers(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(await failedAnswers(responses)).toEqual([]);
});
