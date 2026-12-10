import { render, screen, within } from '@testing-library/react';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadinessProvider } from '../features/readiness';
import { listBacklogs } from '../lib/endpoints/backlog-endpoints';
import {
  getDoneLately,
  getFlow,
  getReadiness,
  getSession,
  getOverview,
  listProjects,
  listRuns,
} from '../lib/endpoints/endpoints';
import { activeMilestoneBacklog, proposedMilestoneBacklog, summaryOf } from '../test/fixtures/backlog-fixtures';
import {
  doneItemsOf,
  mergedRun,
  overviewView,
  questionRun,
  returnsFlow,
  workingRun,
} from '../test/fixtures/overview-fixtures';
import { QueryWrapper } from '../test/render/query-wrapper';

import { listRunsFrom } from '../test/fixtures/runs-page';
import { DashboardShell } from './dashboard-shell';
import HomePage from './page';

vi.mock('../lib/endpoints/endpoints', () => ({
  getReadiness: vi.fn(),
  getStats: vi.fn(),
  listRuns: vi.fn(),
  getFlow: vi.fn(),
  getDoneLately: vi.fn(),
  getOverview: vi.fn(),
  getSession: vi.fn(),
  listProjects: vi.fn(),
  removeRun: vi.fn(),
  createRun: vi.fn(),
  setRunProjects: vi.fn(),
  logout: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({ listBacklogs: vi.fn() }));
vi.mock('../lib/live', async () => (await import('../test/environment/fake-socket')).fakeLive());

const item = (status: 'ok' | 'warn' | 'fail') => ({
  id: 'docker' as const,
  status,
  line: 'docker says so',
  short: 'running',
  action: 'start Docker',
});

/** The fullest Overview: three needs, six working items, five finished lines. */
function fullest(): void {
  const runs = [
    ...Array.from({ length: 3 }, (_, index) => questionRun(`ask-${index}`)),
    ...Array.from({ length: 6 }, (_, index) => workingRun(`work-${index}`)),
    ...Array.from({ length: 5 }, (_, index) => mergedRun(`done-${index}`)),
  ];
  vi.mocked(listRuns).mockImplementation(listRunsFrom(runs));
  vi.mocked(getDoneLately).mockResolvedValue(doneItemsOf(runs));
  vi.mocked(listBacklogs).mockResolvedValue(
    [activeMilestoneBacklog('shop'), proposedMilestoneBacklog('lab')].map(summaryOf),
  );
}

beforeEach(() => {
  window.localStorage.clear();
  window.innerWidth = 1440;
  window.innerHeight = 900;
  vi.mocked(getSession).mockResolvedValue({ user: null });
  vi.mocked(listProjects).mockResolvedValue({ projects: [] });
  vi.mocked(getOverview).mockResolvedValue(overviewView());
  vi.mocked(getFlow).mockImplementation((key) => Promise.resolve(returnsFlow(key, [])));
  fullest();
});

/** A one-line title may end in an ellipsis and a progress bar or a stacked bar (an image) trims its fill, an alert keeps MUI's own auto overflow on text that wraps; no other box may clip or scroll. */
function expectNothingClipped(root: HTMLElement): void {
  const clipped: string[] = [];
  for (const element of [
    root,
    ...root.querySelectorAll<HTMLElement>(
      '*:not(.MuiTypography-noWrap):not(.MuiLinearProgress-root):not([role="img"]):not(title):not(.MuiAlert-message)',
    ),
  ]) {
    const style = getComputedStyle(element);
    // The label of an element is built only for one that fails: serializing every subtree costs more than the checks.
    if (style.overflow !== '' && style.overflow !== 'visible') {
      clipped.push(`overflow ${style.overflow}: ${element.outerHTML.slice(0, 80)}`);
    }
    if (style.display === 'none') {
      clipped.push(`display none: ${element.outerHTML.slice(0, 120)}`);
    }
  }
  expect(clipped).toEqual([]);
  expect(getComputedStyle(root).height).toBe('');
}

describe('Overview layout at 1440x900', () => {
  it('fits the page with a failing readiness report into the real frame at 1440x900', async () => {
    vi.mocked(getReadiness).mockResolvedValue({ items: [item('fail')], checkedAt: null });
    render(
      <ThemeProvider theme={createTheme({ cssVariables: true, colorSchemes: { light: true, dark: true } })}>
        <ReadinessProvider>
          <DashboardShell>
            <HomePage />
          </DashboardShell>
        </ReadinessProvider>
      </ThemeProvider>,
      { wrapper: QueryWrapper },
    );
    const root = (await screen.findByRole('heading', { name: 'Overview' })).parentElement?.parentElement as HTMLElement;
    // The drawer lists the same runs, so each part is read inside its own region.
    const done = screen.getByRole('region', { name: 'Done lately' });
    await within(done).findByText('Title of done-0');
    await screen.findByText('shop · Checkout');
    expect(within(done).getAllByRole('listitem')).toHaveLength(5);
    expect(await within(screen.getByRole('contentinfo')).findByText('A run cannot start yet')).toBeInTheDocument();
    expect(getComputedStyle(root).minHeight).toBe('calc(100vh - 112px)');
    expectNothingClipped(root);
  });
});
