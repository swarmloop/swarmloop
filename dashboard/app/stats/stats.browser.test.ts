import { expect } from '@playwright/test';
import { settledPage } from '@contract/settled/page';
import { test } from '../../test/renderer.spec-helpers';
import { STATS_PAGE_30_DAYS } from '../../test/fixtures/stats-page-fixtures';
import { gotoAtSize } from '../../test/worker-start.spec-helpers';

const CARDS = ['Time in checks and CI', 'Tunings', 'Checks', 'CI jobs'];

test('the Checks and CI tab shows the four cards with the mockup figures, and the tabs keep the in word across reloads', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/stats/checks?in=swarmloop');
  await settledPage(page);
  for (const name of CARDS) {
    await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('tab', { name: 'Checks and CI', selected: true })).toBeVisible();

  const checks = page.getByRole('region', { name: 'Checks', exact: true });
  const flagged = checks.getByRole('row', { name: /dashboard browser/ }).getByText('6.3 min');
  const calm = checks.getByRole('row', { name: /dashboard browser/ }).getByText('8.5 min');
  await expect(flagged).toBeVisible();
  expect(await flagged.evaluate((node) => getComputedStyle(node).color)).not.toBe(
    await calm.evaluate((node) => getComputedStyle(node).color),
  );
  await expect(page.getByText('tuning, 23 Dec').first()).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'CI jobs', exact: true }).getByText(/7 more jobs take under a minute each/),
  ).toBeVisible();

  await page.reload();
  await settledPage(page);
  await expect(page.getByRole('region', { name: 'CI jobs', exact: true })).toBeVisible();
});

test('the Overview tab keeps the in word when the Checks and CI tab is left, and survives a reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/stats/checks?in=swarmloop');
  await settledPage(page);

  await page.getByRole('tab', { name: 'Overview' }).click();
  await expect(page).toHaveURL(/\/stats\?in=swarmloop$/);
  await expect(page.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Statistics', exact: true })).toBeVisible();
  await settledPage(page);

  await page.reload();
  await settledPage(page);
  await expect(page.getByRole('region', { name: 'Statistics', exact: true })).toBeVisible();
});

test('on a phone each table scrolls inside its card and the page does not overflow', async ({ page }) => {
  await gotoAtSize(page, '/stats/checks?in=swarmloop', { width: 390, height: 844 });
  await settledPage(page);
  await expect(page.getByRole('region', { name: 'Checks', exact: true })).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  for (const name of CARDS.slice(0, 4)) {
    const card = page.getByRole('region', { name, exact: true });
    const table = card.getByRole('table').first();
    const [cardBox, scroller] = await Promise.all([
      card.boundingBox(),
      table.evaluate((node) => {
        const holder = node.parentElement as HTMLElement;
        return { clip: holder.scrollWidth > holder.clientWidth, right: holder.getBoundingClientRect().right };
      }),
    ]);
    expect(cardBox).not.toBeNull();
    expect(scroller.clip).toBe(true);
    expect(scroller.right).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1);
  }
});

test('the Statistics page splits, sorts, picks a day, shows all runs and shows no previous captions for All time', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/stats');
  await settledPage(page);

  await page.getByRole('button', { name: '7 days' }).click();
  await expect(page).toHaveURL(/\?range=7d$/);
  await settledPage(page);

  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await expect(page).toHaveURL(/spend=model/);
  await page.getByRole('button', { name: 'Checks', exact: true }).click();
  await expect(page).toHaveURL(/back=checks/);
  await page.getByRole('button', { name: 'Sent back', exact: true }).click();
  await expect(page).toHaveURL(/sort=sent-back/);
  await page.getByRole('button', { name: /Tasks done/ }).click();
  await expect(page).toHaveURL(/figure=tasks/);

  const { keys, tasks } = STATS_PAGE_30_DAYS.buckets;
  const key = keys.find((_, index) => tasks[index] > 0)!;
  await page.getByTestId(`bar-${key}`).click();
  await expect(page).toHaveURL(new RegExp(`at=${key}`));
  await page.getByRole('button', { name: 'Back to all runs' }).click();
  await expect(page).not.toHaveURL(/at=/);

  await page.getByRole('button', { name: /Show all \d+ runs/ }).click();
  await expect(page.getByRole('button', { name: 'Show fewer' })).toBeVisible();

  await page.getByRole('button', { name: 'All time' }).click();
  await expect(page).toHaveURL(/range=all/);
  await settledPage(page);
  await expect(page.getByText(/^previous /)).toHaveCount(0);
});

test('on a phone the Statistics page does not overflow sideways', async ({ page }) => {
  await gotoAtSize(page, '/stats', { width: 390, height: 844 });
  await settledPage(page);
  await expect(page.getByRole('region', { name: 'Statistics', exact: true })).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
