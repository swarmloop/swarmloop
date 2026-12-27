import { expect } from '@playwright/test';
import { settledPage } from '@contract/settled/page';
import { test } from '../../test/renderer.spec-helpers';
import { saveLook } from '../../test/state-looks.spec-helpers';
import { gotoAtSize } from '../../test/worker-start.spec-helpers';

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
] as const;
const SCHEMES = ['light', 'dark'] as const;

test('the settings page shows its Agents section', async ({ page }) => {
  await page.goto('/settings');
  await settledPage(page);
  await expect(page.getByRole('button', { name: 'Agents' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'main' }).first()).toBeVisible();
  await settledPage(page);
});

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the API tokens section, saved as a look on a ${size.name} in ${scheme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/settings/api-tokens', { width: size.width, height: size.height });
      await settledPage(page);
      await expect(page.getByRole('table', { name: 'API tokens' })).toBeVisible();
      await saveLook(page, testInfo, { page: 'settings', state: 'api-tokens', scheme, ...size });
    });
  }
}
