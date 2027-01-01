import { expect, type Locator, type Page } from '@playwright/test';
import { settledPage } from '@contract/settled/page';
import { runFlow } from './fixtures/run-fixtures';

export const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
];

export const SCHEMES = ['light', 'dark'] as const;

interface PageState {
  name: string;
  url: string;
  ready: (page: Page) => Locator;
  /** What the page is given before it opens, such as an answer other than the fixture's. */
  prepare?: (page: Page) => Promise<void>;
  /** What a person does after the page has read and was checked, such as opening a menu that hides the rest of the page. */
  open?: (page: Page) => Promise<void>;
}

/** The Status tab of a finished visit shows no notice of the return that came to implement: the flow's returns keep their counts and lose their words. */
async function answerWithoutReturnNotice(page: Page): Promise<void> {
  const flow = runFlow('run-working');
  const json = { ...flow, returns: flow.returns.map((edge) => ({ ...edge, words: '' })) };
  await page.route(/\/swarmloop-api\/runs\/run-working(\?.*)?$/, (route) => route.fulfill({ json }));
}

/** What a state of the run page shows once it has read, and the words that say so. */
export const STATES: PageState[] = [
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
  {
    name: 'waits-for-task',
    url: '/runs/run-waits-for-task',
    ready: (page: Page) => page.getByText('Waits for another task'),
  },
  {
    name: 'waits-for-planner',
    url: '/runs/run-waits-for-planner',
    ready: (page: Page) => page.getByText('Waits for its planner'),
  },
  {
    name: 'step-menu',
    url: '/runs/run-waits-for-planner',
    ready: (page: Page) => page.getByRole('button', { name: 'Step menu' }),
    open: async (page: Page) => {
      await page.getByRole('button', { name: 'Step menu' }).click();
      await expect(page.getByRole('menuitem', { name: /Resume/ })).toBeVisible();
    },
  },
  { name: 'host-retry', url: '/runs/run-host-retry', ready: (page: Page) => page.getByText('Waits for the code host') },
  {
    name: 'question-for-you',
    url: '/runs/run-question-for-you',
    ready: (page: Page) => page.getByText('Answer the open questions before the run continues.'),
  },
  {
    name: 'stop-needs-resume',
    url: '/runs/run-stop-needs-resume?tab=status',
    ready: (page: Page) => page.getByRole('button', { name: 'Resume' }).first(),
  },
  {
    name: 'waited-visit',
    url: '/runs/run-working/implement/5?tab=status',
    ready: (page: Page) => page.getByText('Waited for the planner'),
    prepare: answerWithoutReturnNotice,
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
