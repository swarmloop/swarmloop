import { expect } from '@playwright/test';
import { settledPage } from '@contract/settled/page';
import { test } from '../../test/renderer.spec-helpers';
import { SCHEMES, SIZES, STATES, expectNothingCut } from '../../test/run-page-states.spec-helpers';
import { gotoAtSize } from '../../test/worker-start.spec-helpers';

// The eight page states were one test that looped over them and ran past the time limit on a loaded machine,
// so each state, size and scheme is a test of its own that opens its state with one navigation.
for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    for (const state of STATES) {
      test(`the run page draws ${state.name} on a ${size.name} in ${scheme}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await gotoAtSize(page, state.url, { width: size.width, height: size.height });
        await settledPage(page);
        await expect(state.ready(page), `${state.name} reads its data`).toBeVisible();
        await expectNothingCut(page, size);
        await settledPage(page);
      });
    }
  }
}
