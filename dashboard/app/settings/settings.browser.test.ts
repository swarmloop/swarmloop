import { expect } from '@playwright/test';
import { settledPage } from '@contract/settled/page';
import { test } from '../../test/renderer.spec-helpers';

test('the settings page shows its Agents section', async ({ page }) => {
  await page.goto('/settings');
  await settledPage(page);
  await expect(page.getByRole('button', { name: 'Agents' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'main' }).first()).toBeVisible();
  await settledPage(page);
});
