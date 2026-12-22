import { expect, type Page } from '@playwright/test';
import { settledPage } from '@contract/settled/page';

export const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
];

export const SCHEMES = ['light', 'dark'] as const;

/** What a state of the run page shows once it has read, and the words that say so. */
export const STATES = [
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
export async function expectNothingCut(page: Page, size: (typeof SIZES)[number]): Promise<void> {
  await settledPage(page);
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
