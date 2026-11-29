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
  getStats,
  listProjects,
  listRuns,
} from '../lib/endpoints/endpoints';
import { activeMilestoneBacklog, proposedMilestoneBacklog } from '../test/backlog-fixtures';
import { statsView } from '../test/fixtures';
import { doneItemsOf, mergedRun, questionRun, returnsFlow, workingRun } from '../test/overview-fixtures';
import { QueryWrapper } from '../test/query-wrapper';
import { mediaWidth } from '../test/viewport';
import { listRunsFrom } from '../test/runs-page';
import { DashboardShell } from './dashboard-shell';
import HomePage from './page';

vi.mock('../lib/endpoints/endpoints', () => ({
  getReadiness: vi.fn(),
  getStats: vi.fn(),
  listRuns: vi.fn(),
  getFlow: vi.fn(),
  getDoneLately: vi.fn(),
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
  vi.mocked(getStats).mockResolvedValue(statsView());
  vi.mocked(getFlow).mockImplementation((key) => Promise.resolve(returnsFlow(key, [])));
  fullest();
});

/** A one-line title may end in an ellipsis and a progress bar trims its fill, an alert keeps MUI's own auto overflow on text that wraps; no other box may clip or scroll. */
function expectNothingClipped(root: HTMLElement): void {
  const clipped: string[] = [];
  for (const element of [
    root,
    ...root.querySelectorAll<HTMLElement>(
      '*:not(.MuiTypography-noWrap):not(.MuiLinearProgress-root):not(title):not(.MuiAlert-message)',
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
  // jsdom has no layout engine and the project has no browser, so pixels cannot be measured here. What is checked: the
  // page lies in the real dashboard frame, grows with its content, no box on it clips or scrolls, and every part is there.
  it.each([
    ['ready', 'ok'],
    ['with a warning', 'warn'],
    ['with a failure', 'fail'],
  ] as const)('keeps every part visible and nothing clipped or scrolling inside, %s', async (_name, status) => {
    vi.mocked(getReadiness).mockResolvedValue({ items: [item(status)], checkedAt: null });
    render(
      <ReadinessProvider>
        <Shell onNewRun={vi.fn()}>
          <HomePage />
        </Shell>
      </ReadinessProvider>,
      { wrapper: QueryWrapper },
    );
    await screen.findByText('Title of done-0');
    await screen.findByText('Checkout');
    const root = screen.getByRole('heading', { name: 'Overview' }).parentElement as HTMLElement;
    const needs = screen.getByRole('region', { name: 'Needs you' });
    expect(within(needs).getAllByRole('link', { name: /Answer|Open/ })).toHaveLength(3);
    expect(within(screen.getByRole('region', { name: 'Numbers' })).getAllByRole('link')).toHaveLength(5);
    const now = screen.getByRole('region', { name: 'Now' });
    expect(within(now).getAllByText(/^Title of work-|^Checkout$/)).toHaveLength(6);
    expect(within(screen.getByRole('region', { name: 'Done lately' })).getAllByRole('listitem')).toHaveLength(5);
    expect(
      within(screen.getByRole('contentinfo')).getAllByRole('link', {
        name: /Stats|Runs|Backlogs|Settings|Connections/,
      }),
    ).toHaveLength(5);
    expectNothingClipped(root);
  });

  it('fits the fullest page with a failing readiness report into the real frame at 1440x900', async () => {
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
    const root = (await screen.findByRole('heading', { name: 'Overview' })).parentElement as HTMLElement;
    // The drawer lists the same runs, so each part is read inside its own region.
    const done = screen.getByRole('region', { name: 'Done lately' });
    await within(done).findByText('Title of done-0');
    const now = screen.getByRole('region', { name: 'Now' });
    await within(now).findByText('Checkout');
    const needs = screen.getByRole('region', { name: 'Needs you' });
    expect(within(needs).getAllByRole('link', { name: /Answer|Open/ })).toHaveLength(3);
    expect(within(screen.getByRole('region', { name: 'Numbers' })).getAllByRole('link')).toHaveLength(5);
    expect(within(now).getAllByText(/^Title of work-|^Checkout$/)).toHaveLength(6);
    expect(within(done).getAllByRole('listitem')).toHaveLength(5);
    expect(await within(screen.getByRole('contentinfo')).findByText('A run cannot start yet')).toBeInTheDocument();
    expect(getComputedStyle(root).maxHeight).toBe('calc(100vh - 112px)');
    expectNothingClipped(root);
  });
});

describe('Overview layout at 375 px', () => {
  mediaWidth(375);

  function renderPage(): void {
    vi.mocked(getReadiness).mockResolvedValue({ items: [item('ok')], checkedAt: null });
    render(
      <ReadinessProvider>
        <Shell onNewRun={vi.fn()}>
          <HomePage />
        </Shell>
      </ReadinessProvider>,
      { wrapper: QueryWrapper },
    );
  }

  const columnsOf = (element: HTMLElement): string => getComputedStyle(element).gridTemplateColumns;

  it('has no height limit, one column of cards and nothing clipped', async () => {
    renderPage();
    await screen.findByText('Title of done-0');
    await screen.findByText('Checkout');
    const root = screen.getByRole('heading', { name: 'Overview' }).parentElement as HTMLElement;
    expect(getComputedStyle(root).maxHeight).toBe('');
    expect(getComputedStyle(root).minHeight).toBe('');
    const now = screen.getByRole('region', { name: 'Now' });
    const needs = screen.getByRole('region', { name: 'Needs you' });
    expect(
      columnsOf(
        within(now)
          .getAllByText(/^Title of work-/)[0]
          .closest('[class*="MuiBox"]')?.parentElement as HTMLElement,
      ),
    ).toBe('minmax(0, 1fr)');
    expect(
      columnsOf(
        within(needs)
          .getAllByRole('link', { name: /Answer|Open/ })[0]
          .closest('div')?.parentElement as HTMLElement,
      ),
    ).toBe('minmax(0, 1fr)');
    expect(within(screen.getByRole('region', { name: 'Numbers' })).getAllByRole('link')).toHaveLength(5);
    expectNothingClipped(root);
  });

  it('stands the placeholders in one column too', async () => {
    vi.mocked(listRuns).mockReturnValue(new Promise(() => undefined));
    vi.mocked(listBacklogs).mockReturnValue(new Promise(() => undefined));
    vi.mocked(getDoneLately).mockReturnValue(new Promise(() => undefined));
    renderPage();
    const [now] = await screen.findAllByTestId('now-placeholder');
    const [needs] = screen.getAllByTestId('needs-placeholder');
    expect(columnsOf(now.parentElement as HTMLElement)).toBe('minmax(0, 1fr)');
    expect(columnsOf(needs.parentElement as HTMLElement)).toBe('minmax(0, 1fr)');
  });
});
