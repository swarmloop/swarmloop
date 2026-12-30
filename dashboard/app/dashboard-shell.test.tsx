import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '@contract/api';
import { getBacklogFigures, listBacklogs } from '../lib/endpoints/backlog-endpoints';
import { getReadiness, getSession, listProjects, listRemote, listRuns, removeRun } from '../lib/endpoints/endpoints';
import { pageScroll, scrollPageDown } from '../test/environment/fake-navigation';
import { receive } from '../test/environment/fake-socket';
import { flowView, runSummary as plainRunSummary } from '../test/fixtures/fixtures';
import { RunsScreen, useRunsList } from '../features/runs';
import { useLiveActions, usePanelPage } from '../features/shell';
import { QueryWrapper } from '../test/render/query-wrapper';
import { backlogFiguresView } from '../test/fixtures/backlog-figures-fixtures';
import { listRunsFrom, runsMessage, runsPage } from '../test/fixtures/runs-page';
import { fakeIntersectionObserver } from '../test/environment/intersection-observer';
import { mediaWidth } from '../test/environment/viewport';
import { DashboardShell } from './dashboard-shell';

/** A run of the backlog the shell selects by default, so the panel lists it. */
const runSummary = (): RunSummary => ({
  ...plainRunSummary(),
  backlog: { name: 'inshop-crm-legacy-rewrite', milestone: 2 },
});

/** The page of run-1 as a run page reports it: a loaded run of the backlog the shell selects by default. */
function RunPage(): React.ReactElement {
  usePanelPage({ backlog: 'inshop-crm-legacy-rewrite', task: null, run: 'run-1', loaded: true });
  return <p>page content</p>;
}

vi.mock('../lib/endpoints/endpoints', () => ({
  getReadiness: vi.fn(),
  listRuns: vi.fn(),
  removeRun: vi.fn(),
  listProjects: vi.fn(),
  listRemote: vi.fn(),
  createRun: vi.fn(),
  setRunProjects: vi.fn(),
  getSession: vi.fn(),
  logout: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({ listBacklogs: vi.fn(), getBacklogFigures: vi.fn() }));
vi.mock('../lib/live', async () => (await import('../test/environment/fake-socket')).fakeLive());

const theme = createTheme({ cssVariables: true, colorSchemes: { light: true, dark: true } });

function renderShell(page: React.ReactNode = <p>page content</p>): void {
  render(
    <ThemeProvider theme={theme}>
      <QueryWrapper>
        <DashboardShell>{page}</DashboardShell>
      </QueryWrapper>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  vi.mocked(getReadiness).mockResolvedValue({ items: [], changedAt: '2026-01-01T00:00:00.000Z' });
  vi.mocked(getSession).mockResolvedValue({ user: null });
  vi.mocked(listBacklogs).mockResolvedValue([]);
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
  vi.mocked(listRuns).mockImplementation(listRunsFrom([runSummary()]));
  vi.mocked(removeRun).mockResolvedValue({ key: 'run-1', commandId: 'c-1', revision: 1, state: 'working' });
  vi.mocked(listProjects).mockResolvedValue({ projects: [] });
  vi.mocked(listRemote).mockResolvedValue({
    repositories: [],
    owners: [],
    reason: null,
    allowedNames: [],
    loading: false,
    error: null,
  });
});

fakeIntersectionObserver();

/** What the run page does: it watches the run that the address names, and reports that run's backlog as the run screen does. */
function OpenRunPage(): null {
  const { watchRun } = useLiveActions();
  const key = /^\/runs\/([^/]+)/.exec(usePathname())?.[1] ?? null;
  usePanelPage(
    key === null
      ? { backlog: null, task: null }
      : { backlog: 'inshop-crm-legacy-rewrite', task: null, run: key, loaded: true },
  );
  useEffect(() => watchRun(key), [watchRun, key]);
  return null;
}

describe('Shell', () => {
  it('shows the pause notice once at the top while the server is paused', async () => {
    renderShell();
    const sentence = 'The server is about to restart; this step starts right after it.';
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();

    act(() => receive('server', { part: { view: { paused: true } } }));
    expect(await screen.findAllByText(sentence)).toHaveLength(1);

    act(() => receive('server', { part: { view: { paused: false } } }));
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();
  });

  it('shows offline until the socket connects, then live', async () => {
    renderShell();

    expect(await screen.findByText('offline')).toBeInTheDocument();

    act(() => receive('connect'));

    expect(await screen.findByText('live')).toBeInTheDocument();
  });

  it('shows the user and Logout only when there is a session', async () => {
    vi.mocked(getSession).mockResolvedValue({ user: 'octocat' });
    renderShell();

    await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: /octocat/ }));

    expect(screen.getByRole('menuitem', { name: 'Log out' })).toBeInTheDocument();
  });

  it('draws no shell on the login page', async () => {
    window.history.pushState(null, '', '/login');
    renderShell();

    expect(screen.getByText('page content')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New run' })).not.toBeInTheDocument();
    expect(listRuns).not.toHaveBeenCalled();
  });

  it('links the logo and the name to the overview, with the selected backlog in the `in` word', async () => {
    renderShell();

    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'swarmloop, overview' })).toHaveAttribute(
        'href',
        '/?in=inshop-crm-legacy-rewrite',
      ),
    );
  });

  it('puts the backlog switch after the logo and has no New run button', async () => {
    renderShell();

    const logo = await screen.findByRole('link', { name: 'swarmloop, overview' });
    const picker = await screen.findByRole('button', { name: 'inshop-crm-legacy-rewrite' });
    expect(logo.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New run' })).not.toBeInTheDocument();
  });

  it('opens the new backlog dialog from + New backlog in the switch', async () => {
    const user = userEvent.setup({ delay: null });
    renderShell();

    await user.click(await screen.findByRole('button', { name: 'inshop-crm-legacy-rewrite' }));
    await user.click(screen.getByRole('menuitem', { name: '+ New backlog' }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('draws the header without a fill of its own: the page background', async () => {
    renderShell();

    const header = (await screen.findByRole('link', { name: 'swarmloop, overview' })).closest('header');
    expect(getComputedStyle(header as Element).backgroundColor).toContain('background-default');
  });

  it('removes a run with DELETE, and goes to / when the open run is the one removed', async () => {
    const user = userEvent.setup({ delay: null });
    window.history.pushState(null, '', '/runs/run-1');
    renderShell(<RunPage />);

    fireEvent.mouseEnter(await screen.findByText('Run one'));
    await user.click(await screen.findByRole('button', { name: 'Remove Run one' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Remove run Run one?' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Remove run' }));

    await waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(removeRun).toHaveBeenCalledWith('run-1');
  });

  it('shows the list error with Retry, and lists the runs again on Retry', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(listRuns).mockRejectedValueOnce(new Error('api is down'));
    renderShell();

    expect(await screen.findByText('Runs could not be loaded: api is down')).toBeInTheDocument();
    expect(screen.queryByText('No runs yet.')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Run one')).toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
  });

  describe('the run column', () => {
    const fixture = () => [
      runSummary(),
      ...[1, 2].map((n) => ({
        ...runSummary(),
        key: `f-${n}`,
        name: `Failed ${n}`,
        title: `Failed ${n}`,
        status: 'failed',
        state: 'failed' as const,
      })),
      ...Array.from({ length: 134 }, (_, n) => ({
        ...runSummary(),
        key: `m-${n}`,
        name: `Merged ${n}`,
        title: `Merged ${n}`,
        state: 'done' as const,
        outcome: 'merged' as const,
      })),
    ];

    it('shows only the active runs, with the counts of every part from the server', async () => {
      vi.mocked(listRuns).mockImplementation(listRunsFrom(fixture()));
      renderShell();

      expect(await screen.findByRole('heading', { name: 'Active runs 3' })).toBeInTheDocument();
      const { tasks } = (await vi.mocked(getBacklogFigures).mock.results[0].value).backlogs[0].scope.all;
      expect(screen.getByRole('link', { name: `Done ${tasks.merged}` })).toHaveAttribute(
        'href',
        '/runs?show=done&backlog=inshop-crm-legacy-rewrite',
      );
      expect(screen.getByRole('link', { name: `Planned ${tasks.waiting}` })).toHaveAttribute(
        'href',
        '/runs?show=planned&backlog=inshop-crm-legacy-rewrite',
      );
      expect(screen.getByText('Run one')).toBeInTheDocument();
      expect(screen.getByText('Failed 2')).toBeInTheDocument();
      expect(screen.queryByText('Merged 0')).not.toBeInTheDocument();
      expect(listRuns).toHaveBeenCalledWith({ part: 'active', q: '' });
    });

    it('opens a run at /runs/<key> with the selected backlog in the `in` word, without scrolling the page', async () => {
      const user = userEvent.setup({ delay: null });
      renderShell();
      await screen.findByText('Run one');
      scrollPageDown();

      await user.click(screen.getByText('Run one'));

      expect(window.location.pathname + window.location.search).toBe('/runs/run-1');
      expect(pageScroll()).toBeGreaterThan(0);
    });

    it('lists only the runs of the selected backlog, with no group heading and no All runs link', async () => {
      const other = {
        ...runSummary(),
        key: 'x-1',
        name: 'Elsewhere',
        title: 'Elsewhere',
        backlog: { name: 'billing', milestone: 1 },
      };
      vi.mocked(listRuns).mockImplementation(listRunsFrom([runSummary(), other]));
      renderShell();

      expect(await screen.findByRole('heading', { name: 'Active runs 1' })).toBeInTheDocument();
      expect(screen.getByText('Run one')).toBeInTheDocument();
      expect(screen.queryByText('Elsewhere')).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'All runs →' })).not.toBeInTheDocument();
      expect(screen.queryByRole('region')).not.toBeInTheDocument();
    });

    it('opens the one New run dialog from + New and lists no run call beyond the live list', async () => {
      const user = userEvent.setup({ delay: null });
      renderShell();
      await screen.findByText('Run one');

      await user.click(screen.getByRole('button', { name: '+ New' }));

      expect(await screen.findByRole('dialog', { name: 'New run' })).toBeInTheDocument();
      expect(new Set(vi.mocked(listRuns).mock.calls.map(([query]) => query.part))).toEqual(new Set(['active']));
    });

    it('counts an epic with a running task once, in Active', async () => {
      vi.mocked(listRuns).mockImplementation(
        listRunsFrom([
          { ...runSummary(), key: 'e-1', name: 'Epic', title: 'Epic', status: 'waiting', state: 'waiting' as const },
          { ...runSummary(), key: 'e-1-A', name: 'Epic task', title: 'Epic task', parentKey: 'e-1' },
        ]),
      );
      renderShell();

      expect(await screen.findByRole('heading', { name: 'Active runs 1' })).toBeInTheDocument();
    });
  });
});

describe('Shell at 375 px', () => {
  mediaWidth(375);

  beforeEach(() => {
    window.history.pushState(null, '', '/runs/run-1');
  });

  it('keeps the run list in a closed drawer that the menu button opens and choosing a run closes', async () => {
    const user = userEvent.setup({ delay: null });
    window.history.pushState(null, '', '/');
    renderShell();

    expect(screen.queryByText('Run one')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open the list of runs' }));
    await user.click(await screen.findByText('Run one'));

    expect(window.location.pathname + window.location.search).toBe('/runs/run-1');
    await waitFor(() => expect(screen.queryByText('Run one')).not.toBeInTheDocument());
  });

  it('hands over to the next active run while the list is in a closed drawer', async () => {
    const other = { ...runSummary(), key: 'run-2', name: 'Run two', title: 'Run two' };
    vi.mocked(listRuns).mockImplementation(
      listRunsFrom([{ ...runSummary(), state: 'done' as const, outcome: 'merged' as const }, other]),
    );
    renderShell(<OpenRunPage />);
    expect(screen.queryByText('Run two')).not.toBeInTheDocument();
    act(() => receive('runs', runsMessage([runSummary(), other])));

    act(() => receive('flow', { key: 'run-1', view: flowView({ key: 'run-1', state: 'working' }) }));
    act(() => receive('flow', { key: 'run-1', view: flowView({ key: 'run-1', state: 'done' }) }));

    await waitFor(() => expect(window.location.pathname).toBe('/runs/run-2'));
  });

  it('has the logo, the backlog switch, the live dot and no New run button in the header, and the nav in the drawer', async () => {
    const user = userEvent.setup({ delay: null });
    renderShell(<RunPage />);

    expect(screen.getByRole('link', { name: 'swarmloop, overview' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'inshop-crm-legacy-rewrite' })).toHaveStyle({ minHeight: '40px' });
    expect(screen.queryByRole('button', { name: 'New run' })).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'offline' })).toBeInTheDocument();
    expect(screen.queryByText('offline')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open the list of runs' }));
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Runs' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Backlogs' })).toBeInTheDocument();
  });

  it('has the Planner icon button in the header, and it opens the planner as a sheet', async () => {
    renderShell();

    await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: 'Planner' }));

    expect(await screen.findByText('There is no backlog to talk to yet.')).toBeInTheDocument();
  });
});

describe('The Runs page with its left list', () => {
  mediaWidth(1280);

  const swarmloop = { name: 'swarmloop', task: 'task', milestone: null };
  const finished = (key: string, backlog: typeof swarmloop): RunSummary => ({
    ...runSummary(),
    key,
    name: key,
    title: `Finished ${key}`,
    status: 'done',
    state: 'done',
    outcome: 'merged',
    endedAt: new Date().toISOString(),
    backlog,
  });
  const working = { ...runSummary(), key: 'work-1', name: 'Work one', title: 'Work one', backlog: swarmloop };
  const failed = {
    ...runSummary(),
    key: 'need-1',
    name: 'Needs one',
    title: 'Needs one',
    status: 'failed',
    state: 'failed' as const,
    backlog: swarmloop,
  };
  const rows = [
    working,
    failed,
    finished('done-a', swarmloop),
    finished('done-b', swarmloop),
    finished('done-c', { ...swarmloop, name: 'blog' }),
  ];

  it('shows the filtered Done runs in the table and the unfiltered active runs in the left list, live', async () => {
    const user = userEvent.setup({ delay: null });
    window.history.pushState(null, '', '/runs?show=done&backlog=swarmloop&in=swarmloop');
    vi.mocked(listRuns).mockImplementation(listRunsFrom(rows));
    renderShell(<RunsScreen backlogs={['blog', 'swarmloop']} />);

    expect(await screen.findByText('Finished done-a')).toBeInTheDocument();
    expect(screen.getByText('Finished done-b')).toBeInTheDocument();
    expect(screen.queryByText('Finished done-c')).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Runs' }),
    ).toHaveAttribute('aria-current', 'page');

    act(() => receive('runs', runsMessage(rows)));

    expect(await screen.findByRole('heading', { name: 'Active runs 2' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /^(Needs you|Working)$/ })).not.toBeInTheDocument();
    expect(screen.getAllByText(/^(Needs one|Work one)$/).map((row) => row.textContent)).toEqual([
      'Work one',
      'Needs one',
    ]);
    expect(screen.getByText('Finished done-a')).toBeInTheDocument();

    const ended = { ...working, status: 'done', state: 'done' as const, outcome: 'merged' as const };
    const after = rows.map((run) => (run.key === working.key ? ended : run));
    const left = runsPage(after, { part: 'active' });
    act(() =>
      receive('runs', {
        query: { part: 'active', q: '' },
        rows: { changed: [], removed: [ended.key], order: left.runs.map((run) => run.key) },
        page: { changed: { counts: left.counts }, removed: [] },
      }),
    );

    expect(await screen.findByRole('heading', { name: 'Active runs 1' })).toBeInTheDocument();
    expect(screen.queryByText('Work one')).not.toBeInTheDocument();

    await user.click(screen.getByText('Needs one'));

    expect(window.location.pathname).toBe('/runs/need-1');
  });
});

describe('Shell on /runs at 375 px', () => {
  mediaWidth(375);

  it('keeps the run list in the drawer that the menu button opens, like every other page', async () => {
    const user = userEvent.setup({ delay: null });
    window.history.pushState(null, '', '/runs');
    renderShell();

    expect(screen.queryByRole('heading', { name: /^Active runs/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open the list of runs' }));

    expect(await screen.findByRole('heading', { name: /^Active runs/ })).toBeInTheDocument();
  });
});

describe('Shell at 1280 px', () => {
  mediaWidth(1280);

  it('keeps the list permanent and the nav in the header', async () => {
    window.history.pushState(null, '', '/runs/run-1');
    renderShell(<RunPage />);

    expect(await screen.findByText('Run one')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open the list of runs' })).not.toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
  });

  it('has the Planner button in the header, and it opens the planner beside the page', async () => {
    renderShell();

    await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: 'Planner' }));

    expect(await screen.findByText('There is no backlog to talk to yet.')).toBeInTheDocument();
  });
});

describe('hands over to the next active run', () => {
  /** A run of the backlog the shell selects by default, started and last changed at the same time. */
  const stamp = (key: string, name: string, updatedAt: string, state: RunSummary['state'] = 'working') => ({
    ...runSummary(),
    key,
    name,
    title: name,
    updatedAt,
    createdAt: updatedAt,
    state,
    ...(state === 'done' ? { outcome: 'merged' as const } : {}),
  });
  const person = { code: 'NEEDS_ANSWERS', message: 'Needs answers', on: 'person' as const };
  const crm = 'inshop-crm-legacy-rewrite';
  const billing = (key: string, createdAt: string): RunSummary => ({
    ...stamp(key, key, createdAt),
    backlog: { name: 'billing', milestone: 1 },
  });

  async function openA(rows: RunSummary[]): Promise<void> {
    vi.mocked(listRuns).mockImplementation(listRunsFrom(rows));
    window.history.pushState(null, '', '/runs/a');
    renderShell(<OpenRunPage />);
    await screen.findByRole('heading', { name: /^Active runs/ });
    scrollPageDown();
  }

  const address = () => window.location.pathname + window.location.search;
  const flowOfA = (state: RunSummary['state'], stateReason = null as typeof person | null) =>
    act(() => receive('flow', { key: 'a', view: flowView({ key: 'a', state, stateReason }) }));
  const others = [
    stamp('old', 'Fix old', '2026-01-01T10:00:00.000Z'),
    stamp('new', 'Fix new', '2026-02-01T10:00:00.000Z'),
    stamp('other', 'Other', '2026-03-01T10:00:00.000Z'),
  ];

  it('opens the top active run when the open run is done, and keeps the page where it is', async () => {
    await openA([stamp('a', 'Fix a', '2026-04-01T10:00:00.000Z', 'done'), ...others]);

    flowOfA('working');
    flowOfA('done');

    await waitFor(() => expect(address()).toBe('/runs/other'));
    expect(pageScroll()).toBeGreaterThan(0);
  });

  it('opens the first run of the list, needs you first and then the newest start, and Back returns to the ended run', async () => {
    const needsYou = {
      ...stamp('waiting-mine', 'Needs you', '2026-01-02T10:00:00.000Z', 'waiting'),
      stateReason: person,
    };
    await openA([
      stamp('a', 'Fix a', '2026-04-01T10:00:00.000Z'),
      needsYou,
      stamp('mine-newer', 'Newer', '2026-03-01T10:00:00.000Z'),
      billing('other', '2026-05-01T10:00:00.000Z'),
    ]);

    flowOfA('working');
    flowOfA('done');

    await waitFor(() => expect(address()).toBe('/runs/waiting-mine'));
    act(() => window.history.back());
    await waitFor(() => expect(address()).toBe('/runs/a'));
    await act(async () => {});
    expect(address()).toBe('/runs/a');
  });

  it("opens the Overview of its backlog when only another backlog's run is left, and a run that starts later does not move the page", async () => {
    await openA([stamp('a', 'Fix a', '2026-04-01T10:00:00.000Z'), billing('other', '2026-05-01T10:00:00.000Z')]);

    flowOfA('working');
    flowOfA('done');

    await waitFor(() => expect(address()).toBe(`/?in=${crm}`));
    act(() =>
      receive(
        'runs',
        runsMessage([
          billing('other', '2026-05-01T10:00:00.000Z'),
          stamp('later', 'Later', '2026-06-01T10:00:00.000Z'),
        ]),
      ),
    );
    await act(async () => {});
    expect(address()).toBe(`/?in=${crm}`);
  });

  it('keeps the page on a run that failed or was stopped', async () => {
    await openA([stamp('a', 'Fix a', '2026-04-01T10:00:00.000Z'), ...others]);

    flowOfA('working');
    flowOfA('failed');
    await act(async () => {});
    expect(address()).toBe('/runs/a');

    flowOfA('stopped');
    await act(async () => {});
    expect(address()).toBe('/runs/a');
  });

  it('opens the first run of the list when a part ends while its epic still works', async () => {
    const epic = stamp('e', 'Epic', '2026-02-01T10:00:00.000Z');
    const part = { ...stamp('a', 'Part', '2026-04-01T10:00:00.000Z'), parentKey: 'e' };
    await openA([part, epic, stamp('old', 'Fix old', '2026-01-01T10:00:00.000Z')]);

    flowOfA('working');
    flowOfA('done');

    await waitFor(() => expect(address()).toBe('/runs/e'));
  });

  it('does not move while the active list has not loaded', async () => {
    vi.mocked(listRuns).mockReturnValue(new Promise(() => undefined));
    window.history.pushState(null, '', '/runs/a');
    renderShell(<OpenRunPage />);

    flowOfA('working');
    flowOfA('done');
    await act(async () => {});
    expect(address()).toBe('/runs/a');

    act(() => receive('runs', runsMessage([stamp('other', 'Other', '2026-03-01T10:00:00.000Z')])));

    await waitFor(() => expect(address()).toBe('/runs/other'));
  });

  it('never hands over a run that was first seen finished', async () => {
    await openA([stamp('a', 'Fix a', '2026-04-01T10:00:00.000Z', 'done'), ...others]);

    await act(async () => {});
    const reads = vi.mocked(listRuns).mock.calls.length;
    flowOfA('done');
    flowOfA('done');

    await act(async () => {});
    expect(vi.mocked(listRuns).mock.calls).toHaveLength(reads);
    expect(address()).toBe('/runs/a');
  });

  it('stays on a run that waits for a person', async () => {
    await openA([stamp('a', 'Fix a', '2026-04-01T10:00:00.000Z'), ...others]);

    await act(async () => {});
    const reads = vi.mocked(listRuns).mock.calls.length;
    flowOfA('working');
    flowOfA('waiting', person);

    await act(async () => {});
    expect(vi.mocked(listRuns).mock.calls).toHaveLength(reads);
    expect(address()).toBe('/runs/a');
  });
});

describe('Shell on /runs at 1280 px', () => {
  mediaWidth(1280);

  function ListConsumer() {
    const { openRun, askRemove, runs } = useRunsList();
    return (
      <div>
        <button type="button" onClick={() => openRun('run-1')}>
          Open through the list
        </button>
        <button type="button" onClick={() => runs[0] && askRemove(runs[0])}>
          Ask to remove through the list
        </button>
      </div>
    );
  }

  beforeEach(() => {
    window.history.pushState(null, '', '/runs');
  });

  it('shows the run column beside the page with the nav in the header, and has no menu button', async () => {
    vi.mocked(getSession).mockResolvedValue({ user: 'octocat' });
    renderShell();

    expect(await screen.findByRole('heading', { name: /^Active runs/ })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Open the/ })).not.toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveStyle({ marginLeft: '360px' });
  });

  it('gives the page the shell openRun, which lands on /runs/<key> without scrolling the page', async () => {
    const user = userEvent.setup({ delay: null });
    renderShell(<ListConsumer />);
    scrollPageDown();

    await user.click(await screen.findByRole('button', { name: 'Open through the list' }));

    expect(window.location.pathname).toBe('/runs/run-1');
    expect(pageScroll()).toBeGreaterThan(0);
  });

  it('shows the column placeholders, not the Runs page view, until the column has its own active list', async () => {
    const shop = { name: 'shop', task: 'task', milestone: null };
    const merged = { ...runSummary(), state: 'done' as const, outcome: 'merged' as const, backlog: shop };
    vi.mocked(listRuns).mockImplementation((query) =>
      query.part === 'active' ? new Promise(() => undefined) : listRunsFrom([merged])(query),
    );
    function FilteredView() {
      const { showList, runs } = useRunsList();
      useEffect(() => showList('done', '', { backlog: 'shop' }), [showList]);
      return <p>The page holds {runs.length}</p>;
    }
    renderShell(<FilteredView />);

    expect(await screen.findByText('The page holds 1')).toBeInTheDocument();
    expect(screen.getByLabelText('Loading runs')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Active runs' })).toBeInTheDocument();
    expect(screen.queryByText(/^Nothing running/)).not.toBeInTheDocument();

    act(() => receive('runs', runsMessage([runSummary()])));

    expect(await screen.findByRole('heading', { name: 'Active runs 1' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Loading runs')).not.toBeInTheDocument();
  });

  it("reads the column's own active list over HTTP while the page holds another view, with no socket", async () => {
    const shop = { name: 'shop', task: 'task', milestone: null };
    const merged = {
      ...runSummary(),
      key: 'm-1',
      title: 'Merged one',
      state: 'done' as const,
      outcome: 'merged' as const,
      backlog: shop,
    };
    vi.mocked(listRuns).mockImplementation(listRunsFrom([runSummary(), merged]));
    function FilteredView() {
      const { showList } = useRunsList();
      useEffect(() => showList('done', '', { backlog: 'shop' }), [showList]);
      return null;
    }
    renderShell(<FilteredView />);

    expect(await screen.findByRole('heading', { name: 'Active runs 1' })).toBeInTheDocument();
    expect(screen.getByText('Run one')).toBeInTheDocument();
    expect(screen.queryByText('Merged one')).not.toBeInTheDocument();
  });

  it('opens the one remove dialog from askRemove', async () => {
    const user = userEvent.setup({ delay: null });
    renderShell(<ListConsumer />);
    await waitFor(() => expect(vi.mocked(listRuns)).toHaveBeenCalled());
    await screen.findByRole('button', { name: 'Ask to remove through the list' });

    await user.click(screen.getByRole('button', { name: 'Ask to remove through the list' }));

    expect(await screen.findByRole('heading', { name: 'Remove run Run one?' })).toBeInTheDocument();
  });
});
