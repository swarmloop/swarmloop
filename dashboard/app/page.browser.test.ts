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

/** The heading and the progress card: side by side when the page's own area is wide, stacked and apart when it is narrow. */
async function expectHeadingAndProgress(page: Page, size: { width: number; beside: boolean }): Promise<void> {
  const heading = page.getByRole('region', { name: 'Milestone heading', includeHidden: true });
  const progress = page.getByRole('region', { name: 'Milestone progress', includeHidden: true });
  await expect(heading).toBeVisible();
  await expect(progress).toBeVisible();
  const [headingBox, progressBox] = [await heading.boundingBox(), await progress.boundingBox()];
  expect(headingBox).not.toBeNull();
  expect(progressBox).not.toBeNull();
  if (size.beside) {
    expect(progressBox!.x).toBeGreaterThanOrEqual(headingBox!.x + headingBox!.width - 1);
  } else {
    expect(progressBox!.y).toBeGreaterThanOrEqual(headingBox!.y + headingBox!.height - 1);
  }
  expect(progressBox!.x + progressBox!.width).toBeLessThanOrEqual(size.width);
}

async function expectOverviewFits(page: Page, size: { width: number; beside: boolean }): Promise<void> {
  const title = page.getByRole('heading', { level: 1, includeHidden: true });
  await expect(title).toBeVisible();
  // The rest of the page draws from its other API answers, so it is judged once they have all arrived.
  await page.waitForLoadState('networkidle');
  // The fixture API's active milestone of its first backlog.
  await expect(title).toHaveText('Record what the legacy system does');
  await expectHeadingAndProgress(page, size);
  await expect(page.getByRole('heading', { name: /^Working now/, includeHidden: true })).toHaveCount(1);
  expect(await clippedBlocks(page)).toEqual([]);
}

test('the overview heading is the milestone title and nothing is clipped at 1440x900 with the planner open', async ({
  page,
}) => {
  const responses = collectApiAnswers(page);
  await openOverview(page, '/?planner=', { width: 1440, height: 900 });
  // The open planner is a drawer over the page: the page does not move, so the card stays beside the heading.
  await expectOverviewFits(page, { width: 1440, beside: true });
  expect(await failedAnswers(responses)).toEqual([]);
});

test('the overview heading is the milestone title, over its progress card, and nothing is clipped at phone width', async ({
  page,
}) => {
  const responses = collectApiAnswers(page);
  await openOverview(page, '/', { width: 390, height: 844 });
  await expectOverviewFits(page, { width: 390, beside: false });
  expect(await failedAnswers(responses)).toEqual([]);
});

test('the overview heading sits beside its progress card at 1440x900 and nothing is clipped', async ({ page }) => {
  const responses = collectApiAnswers(page);
  await openOverview(page, '/', { width: 1440, height: 900 });
  await expectOverviewFits(page, { width: 1440, beside: true });
  expect(await failedAnswers(responses)).toEqual([]);
});
