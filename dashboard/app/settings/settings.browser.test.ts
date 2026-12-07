import { expect } from '@playwright/test';
import { collectApiAnswers, failedAnswers } from '../../test/api-answers.spec-helpers';
import { test } from '../../test/renderer.spec-helpers';

test('the settings page shows its Agents section', async ({ page }) => {
  const responses = collectApiAnswers(page);
  await page.goto('/settings');
  await expect(page.getByRole('button', { name: 'Agents' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'main' }).first()).toBeVisible();
  expect(await failedAnswers(responses)).toEqual([]);
});
