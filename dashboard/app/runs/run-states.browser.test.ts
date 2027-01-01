import { expect } from '@playwright/test';
import { settledPage } from '@contract/settled/page';
import { test } from '../../test/renderer.spec-helpers';
import { SCHEMES, SIZES, STATES, expectNothingCut } from '../../test/run-page-states.spec-helpers';
import { saveLook } from '../../test/state-looks.spec-helpers';
import { gotoAtSize } from '../../test/worker-start.spec-helpers';

// The states a person approved a picture of; each one is saved as a look once it is open.
const APPROVED = [
  'waits-for-task',
  'waits-for-planner',
  'step-menu',
  'host-retry',
  'question-for-you',
  'stop-needs-resume',
  'waited-visit',
];

// The page states were one test that looped over them and ran past the time limit on a loaded machine,
// so each state, size and scheme is a test of its own that opens its state with one navigation.
for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    for (const state of STATES) {
      test(`the run page draws ${state.name} on a ${size.name} in ${scheme}`, async ({ page }, testInfo) => {
        await page.emulateMedia({ colorScheme: scheme });
        await state.prepare?.(page);
        await gotoAtSize(page, state.url, { width: size.width, height: size.height });
        await expectNothingCut(page, size);
        await expect(state.ready(page), `${state.name} reads its data`).toBeVisible();
        if (state.open) {
          await state.open(page);
          await settledPage(page);
        }
        if (APPROVED.includes(state.name)) {
          await saveLook(page, testInfo, { page: 'run', state: state.name, scheme, width: size.width, height: size.height });
        }
      });
    }
  }
}
