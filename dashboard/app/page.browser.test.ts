import { expect, type Locator, type Page } from '@playwright/test';
import { settledPage } from '@contract/settled/page';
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
  await settledPage(page);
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
  // The fixture API's active milestone of its first backlog.
  await expect(title).toHaveText('Record what the legacy system does');
  await expectHeadingAndProgress(page, size);
  await expect(page.getByRole('heading', { name: /^Working now/, includeHidden: true })).toHaveCount(1);
  expect(await clippedBlocks(page)).toEqual([]);
}

test('the overview heading is the milestone title and nothing is clipped at 1440x900 with the planner open', async ({
  page,
}) => {
  await openOverview(page, '/?planner=', { width: 1440, height: 900 });
  // The open planner is a drawer over the page: the page does not move, so the card stays beside the heading.
  await expectOverviewFits(page, { width: 1440, beside: true });
  await settledPage(page);
});

test('the overview heading is the milestone title, over its progress card, and nothing is clipped at phone width', async ({
  page,
}) => {
  await openOverview(page, '/', { width: 390, height: 844 });
  await expectOverviewFits(page, { width: 390, beside: false });
  await settledPage(page);
});

test('the overview heading sits beside its progress card at 1440x900 and nothing is clipped', async ({ page }) => {
  await openOverview(page, '/', { width: 1440, height: 900 });
  await expectOverviewFits(page, { width: 1440, beside: true });
  await settledPage(page);
});

/** The top edge of a box, in pixels from the top of the window. */
async function topOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!.y;
}

/**
 * The browser check shares one store between its tests, so a test that sets or clears the star answer
 * would change another test's answer. Each strip test keeps its own answer in session storage instead.
 */
async function ownStorage(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { value: window.sessionStorage });
  });
}

/** The star strip spans the window at its top; the header, the heading and, on a desktop, the left panel start below it. */
async function expectStripOnTop(page: Page, desktop: boolean): Promise<void> {
  const strip = page.getByRole('region', { name: 'Star on GitHub' });
  await expect(strip).toBeVisible();
  const box = await strip.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBe(0);
  expect(box!.y).toBe(0);
  // The page keeps its scrollbar, so the window the strip fills is the width without it.
  expect(box!.width).toBe(await page.evaluate(() => document.documentElement.clientWidth));
  const bottom = box!.height;
  expect(await topOf(page.getByRole('banner'))).toBeGreaterThanOrEqual(bottom);
  expect(
    await topOf(page.getByRole('region', { name: 'Milestone heading', includeHidden: true })),
  ).toBeGreaterThanOrEqual(bottom);
  if (desktop) {
    expect(await topOf(page.getByText('Active runs', { exact: false }).first())).toBeGreaterThanOrEqual(bottom);
  }
}

test('the star strip spans the window above the header at 1440x900, and Not now puts the header back at the top', async ({
  page,
}) => {
  await ownStorage(page);
  await openOverview(page, '/', { width: 1440, height: 900 });
  await expectStripOnTop(page, true);
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByRole('region', { name: 'Star on GitHub' })).toBeHidden();
  expect(await topOf(page.getByRole('banner'))).toBe(0);
  await settledPage(page);
});

test('the star strip fits one line at phone width, its link and Not now are 40 px tall, and the link opens a new tab', async ({
  page,
}) => {
  await ownStorage(page);
  await openOverview(page, '/', { width: 390, height: 844 });
  await expectStripOnTop(page, false);
  const strip = page.getByRole('region', { name: 'Star on GitHub' });
  expect(await strip.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const link = strip.getByRole('link', { name: 'Star on GitHub' });
  const notNow = page.getByRole('button', { name: 'Not now' });
  await settledPage(page);
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  expect((await notNow.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  const popup = page.waitForEvent('popup');
  await link.click();
  await (await popup).close();
  await expect(strip).toBeHidden();
  await settledPage(page);
});
