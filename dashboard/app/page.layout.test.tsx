import { render, screen, within } from '@testing-library/react';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadinessProvider } from '../features/readiness';
import { Shell } from '../features/shell';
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
import { activeMilestoneBacklog, proposedMilestoneBacklog } from '../test/backlog-fixtures';
import { doneItemsOf, mergedRun, overviewView, questionRun, returnsFlow, workingRun } from '../test/overview-fixtures';
import { QueryWrapper } from '../test/query-wrapper';
import { mediaWidth, overflowing } from '../test/viewport';
import { listRunsFrom } from '../test/runs-page';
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
vi.mock('../lib/live', async () => (await import('../test/fake-socket')).fakeLive());
vi.mock('next/navigation', () => ({ usePathname: vi.fn(), useRouter: vi.fn(), useSearchParams: vi.fn() }));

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
  vi.mocked(listBacklogs).mockResolvedValue([activeMilestoneBacklog('shop'), proposedMilestoneBacklog('lab')]);
}

beforeEach(() => {
  window.localStorage.clear();
  window.innerWidth = 1440;
  window.innerHeight = 900;
  vi.mocked(useRouter).mockReturnValue({ push: vi.fn() } as unknown as ReturnType<typeof useRouter>);
  vi.mocked(usePathname).mockReturnValue('/');
  vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams() as unknown as ReturnType<typeof useSearchParams>);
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

const PARTS = [
  ['Where we are', 2],
  ['Running now', 4],
  ['The period', 4],
  ['Tasks and epics', 2],
  ['What sends work back', 3],
  ['Where the money goes', 3],
  ['Done lately', 4],
  ['Worth knowing', 2],
] as const;

/** The grid cell around a part. */
const cellOf = (name: string): HTMLElement => screen.getByRole('region', { name }).parentElement as HTMLElement;

function renderInShell(): void {
  render(
    <ReadinessProvider>
      <Shell onNewRun={vi.fn()}>
        <HomePage />
      </Shell>
    </ReadinessProvider>,
    { wrapper: QueryWrapper },
  );
}

describe('Overview layout at 1440x900', () => {
  // jsdom has no layout engine and the project has no browser, so pixels cannot be measured here. What is checked: the
  // parts lie in the mockup's rows of a six-column grid, the page grows with its content, no box on it clips or
  // scrolls, and every part is there.
  it.each([
    ['ready', 'ok'],
    ['with a warning', 'warn'],
    ['with a failure', 'fail'],
  ] as const)('lays the parts in the rows of the mockup and clips nothing, %s', async (_name, status) => {
    vi.mocked(getReadiness).mockResolvedValue({ items: [item(status)], checkedAt: null });
    renderInShell();
    await screen.findByText('Title of done-0');
    await screen.findByText('shop · Checkout');
    const root = screen.getByRole('heading', { name: 'Overview' }).parentElement?.parentElement as HTMLElement;
    expect(
      within(screen.getByRole('region', { name: 'Needs you' })).getAllByRole('link', { name: /Answer|Open/ }),
    ).toHaveLength(3);
    expect(PARTS.map(([name]) => getComputedStyle(cellOf(name)).gridColumn)).toEqual(
      PARTS.map(([, span]) => `span ${span}`),
    );
    // Every row adds up to the six columns of the grid.
    const spans = PARTS.map(([, span]) => span);
    for (let row = 0; row < spans.length; row += 2) {
      expect(spans[row] + spans[row + 1]).toBe(6);
    }
    expect(getComputedStyle(cellOf('Done lately').parentElement as HTMLElement).gridTemplateColumns).toBe(
      'repeat(6, minmax(0, 1fr))',
    );
    expect(
      within(screen.getByRole('contentinfo')).getAllByRole('link', {
        name: /Stats|Runs|Backlogs|Settings|Connections/,
      }),
    ).toHaveLength(5);
    expectNothingClipped(root);
  });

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

describe('Overview layout at 390 px', () => {
  mediaWidth(390);

  it('stacks the parts in one column with no height limit, nothing clipped and nothing pushing sideways', async () => {
    vi.mocked(getReadiness).mockResolvedValue({ items: [item('ok')], checkedAt: null });
    renderInShell();
    await screen.findByText('Title of done-0');
    await screen.findByText('shop · Checkout');
    const root = screen.getByRole('heading', { name: 'Overview' }).parentElement?.parentElement as HTMLElement;
    expect(getComputedStyle(root).maxHeight).toBe('');
    expect(getComputedStyle(root).minHeight).toBe('');
    expect(getComputedStyle(cellOf('Done lately').parentElement as HTMLElement).gridTemplateColumns).toBe(
      'minmax(0, 1fr)',
    );
    expect(PARTS.map(([name]) => getComputedStyle(cellOf(name)).gridColumn)).toEqual(PARTS.map(() => 'auto'));
    expect(overflowing(root).filter((element) => !element.closest('.MuiTypography-noWrap'))).toEqual([]);
    expectNothingClipped(root);
  });

  it('stands the placeholders in the same single column', async () => {
    vi.mocked(getOverview).mockReturnValue(new Promise(() => undefined));
    vi.mocked(getDoneLately).mockReturnValue(new Promise(() => undefined));
    vi.mocked(getReadiness).mockResolvedValue({ items: [item('ok')], checkedAt: null });
    renderInShell();
    await screen.findByTestId('period-chart-placeholder');
    expect(getComputedStyle(cellOf('The period').parentElement as HTMLElement).gridTemplateColumns).toBe(
      'minmax(0, 1fr)',
    );
  });
});
