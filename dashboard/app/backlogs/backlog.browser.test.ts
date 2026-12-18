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
import { gotoAtSize } from '../../test/worker-start.spec-helpers';

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
] as const;
const SCHEMES = ['light', 'dark'] as const;

test('the backlog page shows the fixture tasks of the active milestone in several states', async ({ page }) => {
  const responses = collectApiAnswers(page);
  await page.goto('/backlogs/swarmloop');
  for (const title of ['Task f95', 'Task f121', 'Task f123', 'Task f124']) {
    await expect(page.getByText(title).first()).toBeVisible();
  }
  expect(await failedAnswers(responses)).toEqual([]);
});

test('the Merged section shows five merged tasks latest first, folds the rest and opens the merged epic without a bar', async ({
  page,
}) => {
  await page.goto('/backlogs/swarmloop');
  const merged = page.getByRole('region', { name: 'MERGED' });
  await expect(merged).toBeVisible();
  const titles = merged.getByRole('link', { name: /^Task f14\d/ });
  await expect(titles).toHaveText(['Task f140', 'Task f141', 'Task f142', 'Task f143', 'Task f144']);

  await merged.getByRole('button', { name: 'Show 2 more merged' }).click();
  await expect(titles).toHaveText([
    'Task f140',
    'Task f141',
    'Task f142',
    'Task f143',
    'Task f144',
    'Task f145',
    'Task f146',
  ]);
  await expect(merged.getByRole('button', { name: /more merged$/ })).toHaveCount(0);

  await expect(merged.getByText('3 subtasks · 3 merged')).toBeVisible();
  await expect(merged.getByRole('img', { name: 'Subtasks' })).toHaveCount(0);
  await merged.getByRole('button', { name: 'Show subtasks of Task f140' }).click();
  await expect(merged.getByRole('button', { name: '✓ 3 merged' })).toBeVisible();
  await merged.getByRole('button', { name: '✓ 3 merged' }).click();
  await expect(merged.getByRole('link', { name: 'Write the model' })).toBeVisible();
  await expect(merged.getByRole('img', { name: 'Subtasks' })).toHaveCount(0);
});

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the backlog page on a ${size.name} in ${scheme} shows its parts, ${size.name === 'desktop' ? 'the heading beside the card' : 'the heading and the card stacked'}, and cuts nothing`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/backlogs/swarmloop', { width: size.width, height: size.height });
      await expect(page.getByRole('heading', { level: 1, name: 'Sales pipeline' })).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);

      await expect(page.getByRole('group', { name: 'Backlog' })).toBeVisible();
      await expect(page.getByRole('group', { name: 'Milestone' })).toBeVisible();
      await expect(page.getByRole('tab', { name: /^Tasks/ })).toBeVisible();
      await expect(page.getByRole('tab', { name: 'Planner chat' })).toBeVisible();
      for (const section of ['RUNNING', 'UP NEXT', 'MERGED']) {
        await expect(page.getByRole('region', { name: section })).toBeVisible();
      }

      const heading = await page.getByRole('region', { name: 'Milestone heading' }).boundingBox();
      const card = await page.getByRole('region', { name: 'Milestone state' }).boundingBox();
      expect(heading).not.toBeNull();
      expect(card).not.toBeNull();
      if (size.name === 'desktop') {
        expect(card!.x).toBeGreaterThanOrEqual(heading!.x + heading!.width - 1);
        expect(card!.y).toBeLessThan(heading!.y + heading!.height);
      } else {
        expect(card!.y).toBeGreaterThanOrEqual(heading!.y + heading!.height - 1);
      }
      expect(card!.x + card!.width).toBeLessThanOrEqual(size.width);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);

      // One read for the three sections: a call per section makes the test slow on a busy machine.
      const boxes = await page
        .locator('section[aria-label="RUNNING"], section[aria-label="UP NEXT"], section[aria-label="MERGED"]')
        .evaluateAll((sections) =>
          sections.map((section) => {
            const { x, y, width, height } = section.getBoundingClientRect();
            return { x, y: y + window.scrollY, width, height };
          }),
        );
      expect(boxes).toHaveLength(3);
      boxes.forEach((box, index) => {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width);
        if (index > 0) {
          expect(box.y).toBeGreaterThanOrEqual(boxes[index - 1].y + boxes[index - 1].height - 1);
        }
      });
    });
  }
}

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
