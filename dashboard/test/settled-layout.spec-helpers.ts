import { expect, type Locator, type Page } from '@playwright/test';

type BoxOf = Awaited<ReturnType<Locator['boundingBox']>>;

/** The model the implement step's agent runs on, which the step's header shows once its read is drawn. */
const RUNNING_MODEL = 'claude-sonnet-5-5';

/** The box of a locator once two reads in a row are the same, so the element has stopped moving. */
export async function stableBox(locator: Locator): Promise<BoxOf> {
  let previous: string | null = null;
  let box: BoxOf = null;
  await expect
    .poll(async () => {
      box = await locator.boundingBox();
      const key = JSON.stringify(box);
      const still = key === previous;
      previous = key;
      return still;
    })
    .toBe(true);
  return box;
}

/**
 * The run page's step panel tab bar once the layout above it has settled: the step's header is drawn with its figure,
 * the page fonts are loaded, and the tab bar's box has stopped moving. A header drawn before its fonts can wrap its figures
 * differently, which moves the tab bar.
 */
export async function settledTabBar(page: Page): Promise<BoxOf> {
  const tabs = page.getByRole('tablist', { name: 'Step panel', includeHidden: true });
  const panel = page.locator('.MuiPaper-root').filter({ has: tabs }).last();
  await expect(panel.getByText(RUNNING_MODEL, { exact: true }).first()).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  return stableBox(tabs);
}
