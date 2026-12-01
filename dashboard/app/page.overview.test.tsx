import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRouter } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadinessProvider } from '../features/readiness';
import { Shell } from '../features/shell';
import { listBacklogs } from '../lib/endpoints/backlog-endpoints';
import { getDoneLately, getFlow, getOverview, getReadiness, listRuns } from '../lib/endpoints/endpoints';
import { activeMilestoneBacklog } from '../test/backlog-fixtures';
import { emitted, receive } from '../test/fake-socket';
import { doneItemsOf, mergedRun, overviewView, questionRun, returnsFlow, workingRun } from '../test/overview-fixtures';
import { QueryWrapper } from '../test/query-wrapper';
import { listRunsFrom, runsPage } from '../test/runs-page';
import HomePage from './page';

vi.mock('../lib/endpoints/endpoints', () => ({
  getReadiness: vi.fn(),
  listRuns: vi.fn(),
  getFlow: vi.fn(),
  getDoneLately: vi.fn(),
  getOverview: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({ listBacklogs: vi.fn() }));
vi.mock('../lib/live', async () => (await import('../test/fake-socket')).fakeLive());
vi.mock('next/navigation', () => ({ useRouter: vi.fn() }));

const ready = {
  items: [{ id: 'docker' as const, status: 'ok' as const, line: 'docker is running', short: 'running', action: '' }],
  checkedAt: null,
};

function load(runs: Parameters<typeof listRunsFrom>[0]): void {
  vi.mocked(listRuns).mockImplementation(listRunsFrom(runs));
  vi.mocked(getDoneLately).mockResolvedValue(doneItemsOf(runs));
}

beforeEach(() => {
  window.localStorage.clear();
  window.innerWidth = 1440;
  window.innerHeight = 900;
  vi.mocked(useRouter).mockReturnValue({ push: vi.fn() } as unknown as ReturnType<typeof useRouter>);
  vi.mocked(getReadiness).mockResolvedValue(ready);
  vi.mocked(getOverview).mockImplementation((range) => Promise.resolve({ ...overviewView(), range }));
  vi.mocked(getFlow).mockImplementation((key) => Promise.resolve(returnsFlow(key, [])));
  vi.mocked(listBacklogs).mockResolvedValue([]);
  load([]);
});

function renderPage() {
  return render(
    <ReadinessProvider>
      <Shell onNewRun={vi.fn()}>
        <HomePage />
      </Shell>
    </ReadinessProvider>,
    { wrapper: QueryWrapper },
  );
}

const manyRuns = () => [
  ...Array.from({ length: 4 }, (_, index) => questionRun(`ask-${index}`)),
  ...Array.from({ length: 8 }, (_, index) => workingRun(`work-${index}`)),
  ...Array.from({ length: 7 }, (_, index) => mergedRun(`done-${index}`)),
];

describe('Overview page', () => {
  it('reads Done lately once when it opens and never walks the done pages', async () => {
    const served: string[] = [];
    load(manyRuns());
    vi.mocked(listRuns).mockImplementation((query) => {
      served.push(query.part);
      return listRunsFrom(manyRuns())(query);
    });
    renderPage();
    await screen.findByText('Title of done-0');
    expect(getDoneLately).toHaveBeenCalledTimes(1);
    expect(served).not.toContain('done');
  });

  it('orders the parts as the mockup does, under Needs you', async () => {
    load(manyRuns());
    renderPage();
    await screen.findByText('Title of done-0');
    await screen.findByText('shop · Checkout');
    const names = [
      'Needs you',
      'Where we are',
      'Running now',
      'The period',
      'Tasks and epics',
      'What sends work back',
      'Where the money goes',
      'Done lately',
      'Worth knowing',
    ];
    const sections = names.map((name) => screen.getByRole('region', { name }));
    sections.forEach((section, index) => {
      if (index > 0) {
        expect(sections[index - 1].compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    });
    const footer = screen.getByRole('contentinfo');
    expect(sections[8].compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(sections[0]).getAllByRole('link', { name: /Answer|Open|Resume|Run/ })).toHaveLength(3);
    expect(within(sections[7]).getAllByRole('listitem')).toHaveLength(5);
  });

  it('grows with its parts: at least the viewport below the app bar and no fixed height', async () => {
    renderPage();
    const root = screen.getByRole('heading', { name: 'Overview' }).parentElement?.parentElement as HTMLElement;
    expect(getComputedStyle(root).minHeight).toContain('100vh');
    expect(getComputedStyle(root).maxHeight).toBe('');
    expect(getComputedStyle(root).height).toBe('');
    await screen.findByText('shop · Checkout');
  });

  it('shows no lone figure and none of the five old labels', async () => {
    renderPage();
    await screen.findByText('shop · Checkout');
    expect(screen.queryByRole('region', { name: 'Numbers' })).not.toBeInTheDocument();
    for (const label of ['Merged', 'Requirements met', 'Caught and fixed', 'Your input', 'Cost']) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
    expect(screen.queryByText('Now')).not.toBeInTheDocument();
  });

  it('reads Day, Week, 30 days and All, with Week chosen first', async () => {
    renderPage();
    const group = screen.getByRole('group', { name: 'Range' });
    expect(
      within(group)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Day', 'Week', '30 days', 'All']);
    expect(within(group).getByRole('button', { name: 'Week' })).toHaveAttribute('aria-pressed', 'true');
    await vi.waitFor(() => expect(getOverview).toHaveBeenCalledWith('week', expect.any(Number)));
  });

  it('asks the server for the overview while the page is open and ends the watch when it leaves', async () => {
    const { unmount } = renderPage();
    await vi.waitFor(() => expect(emitted).toHaveBeenCalledWith('overview', { range: 'week', tz: expect.any(Number) }));
    expect(emitted).not.toHaveBeenCalledWith('overview', null);

    unmount();

    expect(emitted).toHaveBeenLastCalledWith('overview', null);
  });

  it('switches the range, reads that range and keeps it after a remount', async () => {
    const user = userEvent.setup();
    const { unmount } = renderPage();
    await screen.findByText('shop · Checkout');
    await user.click(screen.getByRole('button', { name: '30 days' }));
    await vi.waitFor(() => expect(getOverview).toHaveBeenCalledWith('30d', expect.any(Number)));
    expect(screen.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');
    unmount();
    renderPage();
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true'),
    );
  });

  it('reads an old stored 30 as 30 days', async () => {
    window.localStorage.setItem('swarmloop.overview.range', '30');
    renderPage();
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true'),
    );
    await vi.waitFor(() => expect(getOverview).toHaveBeenCalledWith('30d', expect.any(Number)));
  });

  it('reads GET /overview again after a reconnect', async () => {
    renderPage();
    await screen.findByText('shop · Checkout');
    act(() => receive('connect'));
    const before = vi.mocked(getOverview).mock.calls.length;
    act(() => receive('connect'));
    await vi.waitFor(() => expect(vi.mocked(getOverview).mock.calls.length).toBe(before + 1));
  });

  it('follows an overview event of its range', async () => {
    renderPage();
    await screen.findByText('shop · Checkout');
    const view = overviewView();
    act(() => receive('overview', { ...view, milestones: [{ ...view.milestones[0], title: 'Payments' }] }));
    expect(await screen.findByText('shop · Payments')).toBeInTheDocument();
  });

  it('shows Nothing running, the New run hint and Connect with no runs', async () => {
    vi.mocked(getOverview).mockResolvedValue({ ...overviewView(), running: { runs: [], more: 0 } });
    renderPage();
    act(() => receive('runs', runsPage([], { part: 'active' })));
    expect(await screen.findByText('Nothing running')).toBeInTheDocument();
    expect(await screen.findByText('No runs yet. New run, top right, starts one.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect GitHub or GitLab' })).toBeInTheDocument();
  });

  it('links the footer and reads Everything is ready', async () => {
    renderPage();
    expect(await screen.findByText('Everything is ready')).toBeInTheDocument();
    const footer = within(screen.getByRole('contentinfo'));
    const links = ['Stats', 'Runs', 'Backlogs', 'Settings', 'Connections'].map((name) =>
      footer.getByRole('link', { name }).getAttribute('href'),
    );
    expect(links).toEqual(['/stats', '/', '/backlogs', '/settings', '/connections']);
  });

  it('shows the readiness panel when a check fails', async () => {
    vi.mocked(getReadiness).mockResolvedValue({
      items: [
        { id: 'docker', status: 'fail', line: 'docker is not running', short: 'not running', action: 'start Docker' },
      ],
      checkedAt: null,
    });
    renderPage();
    expect(await screen.findByText('A run cannot start yet')).toBeInTheDocument();
    expect(screen.queryByText('Everything is ready')).not.toBeInTheDocument();
  });

  it('shows no statistics section or chart and no agent time', async () => {
    load([...manyRuns()]);
    vi.mocked(listBacklogs).mockResolvedValue([activeMilestoneBacklog('shop')]);
    renderPage();
    await screen.findByText('shop · Checkout');
    expect(screen.queryByRole('region', { name: 'Statistics' })).not.toBeInTheDocument();
    expect(screen.queryByText('Runs per day')).not.toBeInTheDocument();
    expect(screen.queryByText('Agent time')).not.toBeInTheDocument();
    expect(screen.queryByText('First-pass rate')).not.toBeInTheDocument();
  });

  /** Every size that text on the page has. Icon titles are tooltips, not text on the page. jsdom does not inherit, so a size comes from the nearest ancestor that sets one. */
  function textSizes(): string[] {
    const sizeOf = (element: HTMLElement | null): string =>
      element === null ? '' : getComputedStyle(element).fontSize || sizeOf(element.parentElement);
    const sizes = new Set<string>();
    for (const element of document.body.querySelectorAll<HTMLElement>('*:not(svg *)')) {
      if ([...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) {
        sizes.add(sizeOf(element));
      }
    }
    return [...sizes].sort();
  }

  it('uses at most three text sizes', async () => {
    load(manyRuns());
    renderPage();
    await screen.findByText('Title of done-0');
    await screen.findByText('Everything is ready');
    expect(textSizes()).toEqual(['0.75rem', '0.875rem']);
  });

  it.each([
    ['with a warning', 'warn', 'Ready, with warnings'],
    ['with a failure', 'fail', 'A run cannot start yet'],
  ] as const)('uses at most three text sizes %s', async (_name, status, title) => {
    load(manyRuns());
    vi.mocked(getReadiness).mockResolvedValue({
      items: [{ id: 'docker', status, line: 'docker is not running', short: 'not running', action: 'start Docker' }],
      checkedAt: null,
    });
    renderPage();
    await screen.findByText('Title of done-0');
    await screen.findByText(title);
    expect(textSizes()).toEqual(['0.75rem', '0.875rem']);
  });

  it('reads the runs once per live change for all three parts', async () => {
    const rows = [questionRun('ask-0'), workingRun('work-0'), mergedRun('done-0')];
    const served: string[] = [];
    load(rows);
    vi.mocked(listRuns).mockImplementation((query) => {
      served.push(query.part);
      return listRunsFrom(rows)(query);
    });
    renderPage();
    await screen.findByText('Title of done-0');
    const count = (part: string): number => served.filter((name) => name === part).length;
    const before = { active: count('active') };

    const changed = rows.map((row) =>
      row.key === 'work-0' ? { ...row, title: 'Changed work', status: 'done' as const } : row,
    );
    act(() => receive('runs', runsPage(changed, { part: 'active' })));

    await vi.waitFor(() => expect(count('active')).toBe(before.active + 1));
    expect(count('done')).toBe(0);
    expect(getDoneLately).toHaveBeenCalledTimes(1);
  });

  it('keeps the rows the parts showed when the read after a live change fails', async () => {
    load(manyRuns());
    renderPage();
    await screen.findByText('Title of done-0');
    vi.mocked(listRuns).mockRejectedValue(new Error('down'));
    // The query cache tells its components through a timer, so the failed read settles under fake time.
    vi.useFakeTimers();
    try {
      act(() => receive('runs', runsPage([workingRun('work-0', { status: 'done' })], { part: 'active' })));
      await act(() => vi.advanceTimersByTimeAsync(10));
    } finally {
      vi.useRealTimers();
    }
    expect(screen.queryByText('Could not load what got done.')).not.toBeInTheDocument();
    expect(screen.getAllByText('Title of done-0').length).toBeGreaterThan(0);
  });
});
