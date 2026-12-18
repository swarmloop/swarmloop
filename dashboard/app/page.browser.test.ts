import { expect, type Page } from '@playwright/test';
import { collectApiAnswers, failedAnswers } from '../test/api-answers.spec-helpers';
import { test } from '../test/renderer.spec-helpers';
import { gotoAtSize } from '../test/worker-start.spec-helpers';

/** The page's blocks that clip their own content: a box wider inside than out, or a text cut by its box. */
async function clippedBlocks(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('main *'))
      .filter((element) => element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0)
      .filter((element) => getComputedStyle(element).display !== 'inline')
      .map((element) => `${element.tagName} ${element.className}: ${element.scrollWidth} > ${element.clientWidth}`),
  );
}

/** Opens the page at a size and waits for the Overview's answer, which the heading is drawn from. */
async function openOverview(page: Page, path: string, size: { width: number; height: number }): Promise<void> {
  const answered = page.waitForResponse((response) => response.url().includes('/swarmloop-api/overview'));
  await gotoAtSize(page, path, size);
  await answered;
}

async function expectOverviewFits(page: Page): Promise<void> {
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toBeVisible();
  // The rest of the page draws from its other API answers, so it is judged once they have all arrived.
  await page.waitForLoadState('networkidle');
  // The fixture API's active milestone of its first backlog.
  await expect(title).toHaveText('Record what the legacy system does');
  expect(await clippedBlocks(page)).toEqual([]);
}

test('the overview heading is the milestone title and nothing is clipped at 1440x900 with the planner open', async ({
  page,
}) => {
  const responses = collectApiAnswers(page);
  await openOverview(page, '/?planner=', { width: 1440, height: 900 });
  await expectOverviewFits(page);
  expect(await failedAnswers(responses)).toEqual([]);
});

test('the overview heading is the milestone title and nothing is clipped at phone width', async ({ page }) => {
  const responses = collectApiAnswers(page);
  await openOverview(page, '/', { width: 390, height: 844 });
  await expectOverviewFits(page);
  expect(await failedAnswers(responses)).toEqual([]);
});
