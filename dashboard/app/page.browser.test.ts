import { expect, type Page } from '@playwright/test';
import { collectApiAnswers, failedAnswers } from '../test/api-answers.spec-helpers';
import { test } from '../test/renderer.spec-helpers';

/** The page's blocks that clip their own content: a box wider inside than out, or a text cut by its box. */
async function clippedBlocks(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('main *'))
      .filter((element) => element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0)
      .filter((element) => getComputedStyle(element).display !== 'inline')
      .map((element) => `${element.tagName} ${element.className}: ${element.scrollWidth} > ${element.clientWidth}`),
  );
}

async function expectOverviewFits(page: Page): Promise<void> {
  // The page draws from its API answers, so it is judged once they have all arrived.
  await page.waitForLoadState('networkidle');
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toBeVisible();
  // The fixture API's active milestone of its first backlog.
  await expect(title).toHaveText('Sales pipeline');
  expect(await clippedBlocks(page)).toEqual([]);
}

test('the overview heading is the milestone title and nothing is clipped at 1440x900 with the planner open', async ({
  page,
}) => {
  const responses = collectApiAnswers(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?planner=');
  await expectOverviewFits(page);
  expect(await failedAnswers(responses)).toEqual([]);
});

test('the overview heading is the milestone title and nothing is clipped at phone width', async ({ page }) => {
  const responses = collectApiAnswers(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expectOverviewFits(page);
  expect(await failedAnswers(responses)).toEqual([]);
});
