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

test('the backlog page shows the fixture tasks in several states', async ({ page }) => {
  const responses = collectApiAnswers(page);
  await page.goto('/backlogs/swarmloop');
  for (const title of ['Task f95', 'Task f121', 'Task f123', 'Task f133']) {
    await expect(page.getByText(title).first()).toBeVisible();
  }
  expect(await failedAnswers(responses)).toEqual([]);
});

test('picking a backlog on the left leaves the page and the list where they were, with the focus on the picked link', async ({
  page,
}) => {
  const responses = collectApiAnswers(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/backlogs/backlog-02?planner=');
  const message = page.getByRole('textbox', { name: 'Message to the planner' });
  await expect(message).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  // The last row of the list: the one that is in view when the list is scrolled to its end, so the click scrolls nothing.
  const picked = page.getByRole('navigation', { name: 'Backlogs' }).getByRole('link').last();
  const href = await picked.getAttribute('href');
  const list = await scrollBoxOf(picked);
  await scrollBoxToEnd(list);
  await scrollWindowToEnd(page);
  const listTop = await boxScrollTop(list);
  const pageTop = await windowScrollTop(page);
  expect(listTop).toBeGreaterThan(0);
  expect(pageTop).toBeGreaterThan(0);

  await picked.click();

  await expect(page).toHaveURL(`${href}?planner=`);
  await expect(message).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  expect(await windowScrollTop(page)).toBe(pageTop);
  expect(await boxScrollTop(await scrollBoxOf(picked))).toBe(listTop);
  await expect(picked).toBeFocused();
  expect(await failedAnswers(responses)).toEqual([]);
});
