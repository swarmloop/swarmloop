import { expect, type Page } from '@playwright/test';
import { collectApiAnswers, failedAnswers } from '../../test/api-answers.spec-helpers';
import { test } from '../../test/renderer.spec-helpers';
import { scrollOffsets, scrollToEnd } from '../../test/scroll-box.spec-helpers';
import { gotoAtSize } from '../../test/worker-start.spec-helpers';

test('the run page shows its steps and the events of a step', async ({ page }) => {
  const responses = collectApiAnswers(page);
  await page.goto('/runs/run-working');
  for (const step of ['requirements', 'implement', 'checks', 'report']) {
    await expect(page.getByText(step, { exact: true }).first()).toBeVisible();
  }
  await page.getByText('implement', { exact: true }).first().click();
  await page.getByRole('tab', { name: /^Output/ }).click();
  await expect(page.getByText('npm').first()).toBeVisible();
  await page.getByRole('tab', { name: /^Planner/ }).click();
  await expect(page.getByText('The plan is ready and implement is working on it.')).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  expect(await failedAnswers(responses)).toEqual([]);
});

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
];
const REVIEW_LINE = 'code review → implement · 4 times · Code review sent it back: requirements, code';

for (const size of SIZES) {
  test(`the run page draws a line for each return inside its board on a ${size.name}`, async ({ page }) => {
    const responses = collectApiAnswers(page);
    await gotoAtSize(page, '/runs/run-working', { width: size.width, height: size.height });

    const lines = page.locator('[data-testid="return-lines"] path[data-return]');
    await expect(lines).toHaveCount(1);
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
    await expect(page.getByLabel(REVIEW_LINE)).toHaveText('code review sent it back×4');
    if (size.name === 'desktop') {
      const label = await page.getByLabel(REVIEW_LINE).boundingBox();
      const bracket = await page.locator('path[data-return="review"]').boundingBox();
      expect(label).not.toBeNull();
      expect(bracket).not.toBeNull();
      const middle = label!.x + label!.width / 2;
      expect(middle).toBeGreaterThanOrEqual(bracket!.x);
      expect(middle).toBeLessThanOrEqual(bracket!.x + bracket!.width);
      expect(label!.y + label!.height / 2).toBeCloseTo(bracket!.y, -1);
    } else {
      const label = await page.getByLabel(REVIEW_LINE).boundingBox();
      const grid = await page.locator('[data-phase-grid]').boundingBox();
      expect(label!.y + label!.height).toBeLessThanOrEqual(grid!.y);
    }
    await page.getByLabel(REVIEW_LINE).hover();
    await expect(page.getByRole('tooltip')).toHaveText(REVIEW_LINE);
    expect(await failedAnswers(responses)).toEqual([]);
  });
}

test('picking a run on the left leaves the page and the list where they were, with the focus on the picked row', async ({
  page,
}) => {
  const responses = collectApiAnswers(page);
  await gotoAtSize(page, '/runs/run-active-01?in=swarmloop', { width: 1440, height: 900 });
  await page.getByRole('tab', { name: /^Planner/ }).click();
  await expect(page.getByRole('textbox', { name: 'Message to the planner' })).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  const picked = page.locator('[data-nav]').filter({ hasText: 'Title of run-active-18' });
  const before = await scrollToEnd(picked);
  expect(before.box).toBeGreaterThan(0);
  expect(before.window).toBeGreaterThan(0);

  await picked.click();

  await expect(page).toHaveURL(/\/runs\/run-active-18\?in=swarmloop$/);
  await expect(page.getByRole('main').getByText('Title of run-active-18', { exact: true }).first()).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  expect(await scrollOffsets(picked)).toEqual(before);
  await expect(picked).toBeFocused();
  expect(await failedAnswers(responses)).toEqual([]);
});

const SCHEMES = ['light', 'dark'] as const;

/** What a state of the run page shows once it has read, and the words that say so. */
const STATES = [
  { name: 'Status', url: '/runs/run-working?tab=status', ready: (page: Page) => page.getByText('npx jest').first() },
  { name: 'Output', url: '/runs/run-working?tab=output', ready: (page: Page) => page.getByText('npm').first() },
  {
    name: 'Planner',
    url: '/runs/run-working?tab=planner',
    ready: (page: Page) => page.getByText('The plan is ready and implement is working on it.'),
  },
  {
    name: 'a checks step',
    url: '/runs/run-working/checks',
    ready: (page: Page) => page.getByText('All checks passed'),
  },
  {
    name: 'Brief',
    url: '/runs/run-working?tab=brief',
    ready: (page: Page) => page.getByRole('group', { name: 'Part of the brief and plan' }),
  },
  {
    name: 'Plan',
    url: '/runs/run-working?tab=brief&part=plan',
    ready: (page: Page) => page.getByRole('list', { name: 'Plan checklist' }),
  },
  {
    name: 'Decisions',
    url: '/runs/run-epic?tab=brief&part=decisions',
    ready: (page: Page) => page.getByText('Store times in UTC').first(),
  },
  { name: 'Subtasks', url: '/runs/run-epic', ready: (page: Page) => page.getByRole('region', { name: 'Tasks' }) },
];

/** The page reads and draws nothing cut: it is as wide as the window, and its steps board sits above its panel. */
async function expectNothingCut(page: Page, size: (typeof SIZES)[number]): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  const { overflow, tall } = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    tall: document.documentElement.scrollHeight > window.innerHeight,
  }));
  expect(overflow).toBeLessThanOrEqual(0);
  if (size.name === 'phone') {
    expect(tall).toBe(true);
  }
  const board = await page.locator('[data-phase-grid]').boundingBox();
  const tabs = await page.getByRole('tablist', { name: 'Step panel' }).boundingBox();
  expect(board).not.toBeNull();
  expect(tabs).not.toBeNull();
  expect(tabs!.y).toBeGreaterThanOrEqual(board!.y + board!.height - 1);
}

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the run page draws each tab, a checks step, the Brief and plan parts and an epic on a ${size.name} in ${scheme}`, async ({
      page,
    }) => {
      const responses = collectApiAnswers(page);
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/runs/run-working', { width: size.width, height: size.height });
      for (const state of STATES) {
        await page.goto(state.url);
        await expect(state.ready(page), `${state.name} reads its data`).toBeVisible();
        await expectNothingCut(page, size);
      }
      expect(await failedAnswers(responses)).toEqual([]);
    });

    test(`the run page places the board card, the count chip, the returned card, Resources and Started as drawn on a ${size.name} in ${scheme}`, async ({
      page,
    }) => {
      const responses = collectApiAnswers(page);
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/runs/run-working', { width: size.width, height: size.height });
      await expect(page.getByRole('region', { name: 'Resources' })).toBeVisible();
      await expectNothingCut(page, size);

      const card = page.getByTestId('board-card');
      const cardBox = await card.boundingBox();
      expect(await card.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe('1px');
      for (const inner of [page.locator('[data-phase-grid]'), page.locator('[data-testid="return-lines"] path')]) {
        const box = await inner.first().boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(cardBox!.x);
        expect(box!.y).toBeGreaterThanOrEqual(cardBox!.y);
        expect(box!.x + box!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width);
        expect(box!.y + box!.height).toBeLessThanOrEqual(cardBox!.y + cardBox!.height);
      }

      const title = await page.getByText('Code review sent it back', { exact: true }).boundingBox();
      const link = await page.getByRole('button', { name: 'Open the review →' }).boundingBox();
      expect(title).not.toBeNull();
      expect(link).not.toBeNull();
      expect(Math.abs(title!.y + title!.height / 2 - (link!.y + link!.height / 2))).toBeLessThanOrEqual(
        size.name === 'desktop' ? 8 : 60,
      );

      const resources = page.getByRole('region', { name: 'Resources' });
      const heading = await resources.getByRole('button', { name: 'Resources' }).boundingBox();
      const chart = await resources.getByRole('img', { name: 'CPU and memory' }).boundingBox();
      expect(heading!.y + heading!.height).toBeLessThanOrEqual(chart!.y);
      if (await page.getByRole('region', { name: 'Images' }).count()) {
        const strip = await page.getByRole('region', { name: 'Images' }).boundingBox();
        const now = await page.getByText('Now', { exact: true }).boundingBox();
        const box = await resources.boundingBox();
        expect(strip!.y).toBeGreaterThanOrEqual(now!.y);
        expect(strip!.y + strip!.height).toBeLessThanOrEqual(box!.y + 1);
      }

      const started = page.getByLabel('Figures of the run').locator('div[tabindex="0"]').filter({ hasText: 'Started' });
      const caption = await started.getByText(/^by /).boundingBox();
      expect(caption!.height).toBeLessThan(24);
      await started.focus();
      await expect(page.getByRole('tooltip')).toBeVisible();
      await page.goto('/runs/run-working/checks');
      const chip = page.getByRole('tab', { name: /^Output/ }).locator('[data-count-chip]');
      await expect(page.getByRole('tab', { name: 'Status' })).toBeVisible();
      await expect(chip).toHaveCount(0);
      await page.goto('/runs/run-working?tab=output');
      await expect(chip).toBeVisible();
      const all = await page.getByRole('button', { name: /^All \d+$/ }).textContent();
      expect(await chip.textContent()).toBe(all?.replace(/^All\s*/, ''));
      expect(await failedAnswers(responses)).toEqual([]);
    });

    test(`the Planner opens as a drawer over the run page on a ${size.name} in ${scheme}, and the page behind does not move`, async ({
      page,
    }) => {
      const responses = collectApiAnswers(page);
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/runs/run-working', { width: size.width, height: size.height });
      await expect(page.getByRole('tab', { name: 'Status', selected: true })).toBeVisible();
      // The step's header is one line until its read is in and taller after it, so both reads wait for that read.
      await expect(page.getByLabel('Loading the step')).toHaveCount(0);
      const before = await page.getByRole('tablist', { name: 'Step panel' }).boundingBox();

      await page.goto('/runs/run-working?planner=');
      await expect(page.getByText('Plan the checkout')).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      await expect(page.getByLabel('Loading the step')).toHaveCount(0);
      // The drawer slides in: measure it once its box has stopped moving between two reads.
      const dialog = page.getByRole('dialog', { name: 'Planner' });
      let previous = '';
      await expect
        .poll(async () => {
          const box = JSON.stringify(await dialog.boundingBox());
          const still = box === previous;
          previous = box;
          return still;
        })
        .toBe(true);

      const drawer = await dialog.boundingBox();
      expect(drawer).not.toBeNull();
      expect(drawer!.x + drawer!.width).toBeLessThanOrEqual(size.width + 1);
      expect(drawer!.y).toBeLessThanOrEqual(1);
      if (size.name === 'desktop') {
        expect(drawer!.width / size.width).toBeCloseTo(0.75, 1);
      } else {
        expect(drawer!.width).toBeCloseTo(size.width, -1);
      }
      await expect(page.locator('.MuiBackdrop-root')).toBeVisible();
      const behind = page.getByRole('tablist', { name: 'Step panel', includeHidden: true });
      const after = await behind.boundingBox();
      expect(after).not.toBeNull();
      expect(Math.abs(after!.x - before!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      expect(await failedAnswers(responses)).toEqual([]);
    });
  }
}
