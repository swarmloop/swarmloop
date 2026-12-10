import { expect } from '@playwright/test';
import { collectApiAnswers, failedAnswers } from '../../test/api-answers.spec-helpers';
import { test } from '../../test/renderer.spec-helpers';
import {
  boxScrollTop,
  scrollBoxOf,
  scrollBoxToEnd,
  scrollWindowToEnd,
  windowScrollTop,
} from '../../test/scroll-box.spec-helpers';

test('the run page shows its steps and the events of a step', async ({ page }) => {
  const responses = collectApiAnswers(page);
  await page.goto('/runs/run-working');
  for (const step of ['requirements', 'implement', 'checks', 'report']) {
    await expect(page.getByText(step, { exact: true }).first()).toBeVisible();
  }
  await page.getByText('implement', { exact: true }).first().click();
  await expect(page.getByText('npm').first()).toBeVisible();
  await expect(page.getByText('The plan is ready and implement is working on it.')).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  expect(await failedAnswers(responses)).toEqual([]);
});

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
];
const CHECKS_LINE = 'checks → implement · once · Checks sent it back: dashboard tests';
const REVIEW_LINE = 'code review → implement · 2 times · Code review sent it back: requirements, quality';

for (const size of SIZES) {
  test(`the run page draws a line for each return inside its board on a ${size.name}`, async ({ page }) => {
    const responses = collectApiAnswers(page);
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto('/runs/run-working');

    const lines = page.locator('[data-testid="return-lines"] path[data-return]');
    await expect(lines).toHaveCount(2);
    const board = await page.locator('[data-phase-grid]').locator('..').boundingBox();
    const firstCard = await page.locator('[data-phase] button').first().boundingBox();
    expect(board).not.toBeNull();
    expect(firstCard).not.toBeNull();
    for (const line of await lines.all()) {
      const box = await line.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(board!.x - 1);
      expect(box!.y).toBeGreaterThanOrEqual(board!.y - 1);
      expect(box!.x + box!.width).toBeLessThanOrEqual(board!.x + board!.width + 1);
      expect(box!.y + box!.height).toBeLessThanOrEqual(board!.y + board!.height + 1);
      if (size.name === 'desktop') {
        expect(box!.y + box!.height).toBeLessThanOrEqual(firstCard!.y);
      }
    }
    await expect(page.getByLabel(CHECKS_LINE)).toBeVisible();
    await expect(page.getByLabel(REVIEW_LINE)).toBeVisible();
    await page.getByLabel(REVIEW_LINE).hover();
    await expect(page.getByRole('tooltip')).toHaveText(REVIEW_LINE);
    expect(await failedAnswers(responses)).toEqual([]);
  });
}

test('picking a run on the left leaves the page and the list where they were, with the focus on the picked row', async ({
  page,
}) => {
  const responses = collectApiAnswers(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/runs/run-listed-01?show=done');
  await expect(page.getByRole('textbox', { name: 'Message to the planner' })).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  const picked = page.locator('[data-nav]').filter({ hasText: 'Title of run-listed-18' });
  const list = await scrollBoxOf(picked);
  await scrollBoxToEnd(list);
  await scrollWindowToEnd(page);
  const listTop = await boxScrollTop(list);
  const pageTop = await windowScrollTop(page);
  expect(listTop).toBeGreaterThan(0);
  expect(pageTop).toBeGreaterThan(0);

  await picked.click();

  await expect(page).toHaveURL(/\/runs\/run-listed-18\?show=done$/);
  await expect(page.getByRole('main').getByText('Title of run-listed-18', { exact: true }).first()).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  expect(await windowScrollTop(page)).toBe(pageTop);
  expect(await boxScrollTop(await scrollBoxOf(picked))).toBe(listTop);
  await expect(picked).toBeFocused();
  expect(await failedAnswers(responses)).toEqual([]);
});
