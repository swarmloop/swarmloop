import { expect, type Page } from '@playwright/test';
import { collectApiAnswers, failedAnswers } from '../../test/api-answers.spec-helpers';
import { test } from '../../test/renderer.spec-helpers';
import { scrollWindowToEnd, windowScrollTop } from '../../test/scroll-box.spec-helpers';

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
] as const;
const SCHEMES = ['light', 'dark'] as const;

/** Opens the Runs page and waits for what the layout needs: the first run, and the layout of the window's width. */
async function openRuns(page: Page, scheme: (typeof SCHEMES)[number], size: (typeof SIZES)[number]): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto('/runs?show=all');
  await expect(page.getByText('Title of run-working').first()).toBeVisible();
  // The page may first draw for a wider window, until the window's own size reaches it: wait for the layout of its width.
  await expect(page.getByTestId('column-names')).toHaveCount(size.name === 'desktop' ? 1 : 0);
}

for (const size of SIZES) {
  // The window opens at the size, so the page is never resized after it loads.
  test.describe(`the Runs page on a ${size.name}`, () => {
    test.use({ windowSize: { width: size.width, height: size.height } });

    test(`shows ${size.name === 'desktop' ? 'its table' : "the run list's rows"}, its parts and answers from the API`, async ({
      page,
    }) => {
      const responses = collectApiAnswers(page);
      await openRuns(page, 'light', size);

      await expect(page.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
      await expect(page.getByRole('group', { name: 'Part' })).toContainText('All');
      expect(await failedAnswers(responses)).toEqual([]);
    });

    for (const scheme of SCHEMES) {
      test(`in ${scheme} cuts nothing and overlaps nothing`, async ({ page }) => {
        await openRuns(page, scheme, size);
        await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);

        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow).toBeLessThanOrEqual(0);

        // One read for every row: a call per row makes the test slow on a busy machine.
        const boxes = await page.locator('[data-nav]').evaluateAll((rows) =>
          rows.map((row) => {
            const { x, y, width, height } = row.getBoundingClientRect();
            return { x, y: y + window.scrollY, width, height };
          }),
        );
        expect(boxes.length).toBeGreaterThan(10);
        boxes.forEach((box, index) => {
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(size.width);
          if (index > 0) {
            expect(box.y).toBeGreaterThanOrEqual(boxes[index - 1].y + boxes[index - 1].height - 1);
          }
        });
      });
    }

    test(`picking a row on a scrolled page opens the run and keeps the page's scroll position`, async ({ page }) => {
      const responses = collectApiAnswers(page);
      await openRuns(page, 'light', size);
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      await scrollWindowToEnd(page);
      const pageTop = await windowScrollTop(page);
      expect(pageTop).toBeGreaterThan(0);

      const picked = page.locator('[data-nav]').last();
      const title = (
        await picked
          .getByText(/^Title of /)
          .first()
          .innerText()
      ).trim();
      await picked.getByText(title, { exact: true }).first().click();

      await expect(page).toHaveURL(/\/runs\/run-[\w-]+$/);
      await expect(page.getByRole('main').getByText(title, { exact: true }).first()).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      expect(await windowScrollTop(page)).toBe(pageTop);
      expect(await failedAnswers(responses)).toEqual([]);
    });
  });
}
