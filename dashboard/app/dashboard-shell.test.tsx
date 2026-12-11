import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '@contract/api';
import { listBacklogs } from '../lib/endpoints/backlog-endpoints';
import { getSession, listProjects, listRemote, listRuns, removeRun } from '../lib/endpoints/endpoints';
import { pageScroll, scrollPageDown } from '../test/environment/fake-navigation';
import { receive } from '../test/environment/fake-socket';
import { flowView, runSummary } from '../test/fixtures/fixtures';
import { useLiveActions } from '../features/shell';
import { QueryWrapper } from '../test/render/query-wrapper';
import { listRunsFrom } from '../test/fixtures/runs-page';
import { fakeIntersectionObserver } from '../test/environment/intersection-observer';
import { mediaWidth } from '../test/environment/viewport';
import { DashboardShell } from './dashboard-shell';

vi.mock('../lib/endpoints/endpoints', () => ({
  listRuns: vi.fn(),
  removeRun: vi.fn(),
  listProjects: vi.fn(),
  listRemote: vi.fn(),
  createRun: vi.fn(),
  setRunProjects: vi.fn(),
  getSession: vi.fn(),
  logout: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({ listBacklogs: vi.fn() }));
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
  vi.mocked(getSession).mockResolvedValue({ user: null });
  vi.mocked(listBacklogs).mockResolvedValue([]);
  vi.mocked(listRuns).mockImplementation(listRunsFrom([runSummary()]));
  vi.mocked(removeRun).mockResolvedValue({ key: 'run-1' });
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

/** What the run page does: it watches the run that the address names. */
function OpenRunPage(): null {
  const { watchRun } = useLiveActions();
  const key = /^\/runs\/([^/]+)/.exec(usePathname())?.[1] ?? null;
  useEffect(() => watchRun(key), [watchRun, key]);
  return null;
}

describe('Shell', () => {
  it('shows the pause notice once at the top while the server is paused', async () => {
    renderShell();
    const sentence = 'The server is about to restart; this step starts right after it.';
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();

    act(() => receive('server', { paused: true }));
    expect(await screen.findAllByText(sentence)).toHaveLength(1);

    act(() => receive('server', { paused: false }));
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

  it('links the logo and the name to the overview', async () => {
    renderShell();

    expect(await screen.findByRole('link', { name: 'swarmloop, overview' })).toHaveAttribute('href', '/');
  });

  it('opens the new run dialog from the New run button', async () => {
    const user = userEvent.setup({ delay: null });
    renderShell();

    await user.click(screen.getByRole('button', { name: 'New run' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'New run' })).toBeInTheDocument();
  });

  it('removes a run with DELETE, and goes to / when the open run is the one removed', async () => {
    const user = userEvent.setup({ delay: null });
    window.history.pushState(null, '', '/runs/run-1');
    renderShell();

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

  describe('run filter', () => {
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

    it('opens on Active with the counts and shows only the active runs', async () => {
      vi.mocked(listRuns).mockImplementation(listRunsFrom(fixture()));
      renderShell();

      expect(await screen.findByRole('button', { name: 'Active 3' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: 'Done 134' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'All 137' })).toBeInTheDocument();
      expect(screen.getByText('Run one')).toBeInTheDocument();
      expect(screen.getByText('Failed 2')).toBeInTheDocument();
      expect(screen.queryByText('Merged 0')).not.toBeInTheDocument();
    });

    it('opens on Done when the address says ?show=done', async () => {
      vi.mocked(listRuns).mockImplementation(listRunsFrom(fixture()));
      window.history.pushState(null, '', '/?show=done');
      renderShell();

      expect(await screen.findByText('Merged 0')).toBeInTheDocument();
      expect(screen.queryByText('Run one')).not.toBeInTheDocument();
    });

    it('shows every run on ?show=all', async () => {
      vi.mocked(listRuns).mockImplementation(listRunsFrom(fixture()));
      window.history.pushState(null, '', '/?show=all');
      renderShell();

      expect(await screen.findByText('Merged 0')).toBeInTheDocument();
      expect(screen.getByText('Run one')).toBeInTheDocument();
    });

    it('writes the chosen part to the address', async () => {
      const user = userEvent.setup({ delay: null });
      vi.mocked(listRuns).mockImplementation(listRunsFrom(fixture()));
      renderShell();

      await user.click(await screen.findByRole('button', { name: 'Done 134' }));
      expect(window.location.search).toBe('?show=done');
      await user.click(screen.getByRole('button', { name: 'All 137' }));
      expect(window.location.search).toBe('?show=all');
    });

    describe('keeps the chosen part when it leaves the list page', () => {
      const merged = {
        ...runSummary(),
        key: 'm-0',
        name: 'Merged 0',
        title: 'Merged 0',
        state: 'done' as const,
        outcome: 'merged' as const,
      };
      const showing = (show: string) => window.history.pushState(null, '', `/?${show}`);

      it('opens a run with ?show= in the address, so the run stays in the list', async () => {
        const user = userEvent.setup({ delay: null });
        vi.mocked(listRuns).mockImplementation(listRunsFrom([merged]));
        showing('show=done');
        renderShell();

        await user.click(await screen.findByText('Merged 0'));

        expect(window.location.pathname + window.location.search).toBe('/runs/m-0?show=done');
      });

      it('picks a run without scrolling the page', async () => {
        const user = userEvent.setup({ delay: null });
        vi.mocked(listRuns).mockImplementation(listRunsFrom([merged]));
        showing('show=done');
        renderShell();
        await screen.findByText('Merged 0');
        scrollPageDown();

        await user.click(screen.getByText('Merged 0'));

        expect(window.location.pathname + window.location.search).toBe('/runs/m-0?show=done');
        expect(pageScroll()).toBeGreaterThan(0);
      });

      const authRun = { ...merged, key: 'm-1', name: 'Auth fix', title: 'Auth fix' };

      it('opens a run with the filter kept next to the part', async () => {
        const user = userEvent.setup({ delay: null });
        vi.mocked(listRuns).mockImplementation(listRunsFrom([authRun]));
        showing('show=done&filter=auth');
        renderShell();

        await user.click(await screen.findByText('Auth fix'));

        expect(window.location.pathname + window.location.search).toBe('/runs/m-1?show=done&filter=auth');
      });

      it('goes back to the list with the part and filter after the open run is removed', async () => {
        const user = userEvent.setup({ delay: null });
        vi.mocked(listRuns).mockImplementation(listRunsFrom([authRun]));
        vi.mocked(removeRun).mockResolvedValue({ key: 'm-1' });
        window.history.pushState(null, '', '/runs/m-1?show=done&filter=auth');
        renderShell();

        fireEvent.mouseEnter(await screen.findByText('Auth fix'));
        await user.click(await screen.findByRole('button', { name: 'Remove Auth fix' }));
        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove run' }));

        await waitFor(() => expect(window.location.pathname + window.location.search).toBe('/?show=done&filter=auth'));
      });

      it('opens a run with nothing added while the address has no part', async () => {
        const user = userEvent.setup({ delay: null });
        renderShell();

        await user.click(await screen.findByText('Run one'));

        expect(window.location.pathname + window.location.search).toBe('/runs/run-1');
      });

      it('goes back to the list with ?show= in the address after the open run is removed', async () => {
        const user = userEvent.setup({ delay: null });
        vi.mocked(listRuns).mockImplementation(listRunsFrom([merged]));
        vi.mocked(removeRun).mockResolvedValue({ key: 'm-0' });
        window.history.pushState(null, '', '/runs/m-0?show=done');
        renderShell();

        fireEvent.mouseEnter(await screen.findByText('Merged 0'));
        await user.click(await screen.findByRole('button', { name: 'Remove Merged 0' }));
        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove run' }));

        await waitFor(() => expect(window.location.pathname + window.location.search).toBe('/?show=done'));
      });

      it('keeps only a known part of the address, never another query', async () => {
        const user = userEvent.setup({ delay: null });
        showing('show=nope&q=secret');
        renderShell();

        await user.click(await screen.findByText('Run one'));

        expect(window.location.pathname + window.location.search).toBe('/runs/run-1?show=active');
      });
    });

    it('counts an epic with a running task once, in Active', async () => {
      vi.mocked(listRuns).mockImplementation(
        listRunsFrom([
          { ...runSummary(), key: 'e-1', name: 'Epic', title: 'Epic', status: 'waiting', state: 'waiting' as const },
          { ...runSummary(), key: 'e-1-A', name: 'Epic task', title: 'Epic task', parentKey: 'e-1' },
        ]),
      );
      renderShell();

      expect(await screen.findByRole('button', { name: 'Active 1' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'All 1' })).toBeInTheDocument();
    });

    it('finds a run by a word of its name', async () => {
      const user = userEvent.setup({ delay: null });
      vi.mocked(listRuns).mockImplementation(listRunsFrom(fixture()));
      renderShell();

      await user.type(await screen.findByPlaceholderText('Filter runs'), 'failed 2');

      expect(screen.getByText('Failed 2')).toBeInTheDocument();
      expect(screen.queryByText('Failed 1')).not.toBeInTheDocument();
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

    act(() => receive('flow', { key: 'run-1', view: flowView({ key: 'run-1', state: 'working' }) }));
    act(() => receive('flow', { key: 'run-1', view: flowView({ key: 'run-1', state: 'done' }) }));

    await waitFor(() => expect(window.location.pathname).toBe('/runs/run-2'));
  });

  it('has the logo, the live dot and a New run icon button in the header, and the nav in the drawer', async () => {
    const user = userEvent.setup({ delay: null });
    renderShell();

    expect(screen.getByRole('link', { name: 'swarmloop, overview' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'offline' })).toBeInTheDocument();
    expect(screen.queryByText('offline')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open the list of runs' }));
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Runs' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Backlogs' })).toBeInTheDocument();
  });

  it('opens New run from the icon button', async () => {
    renderShell();

    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'New run' }));

    expect(within(await screen.findByRole('dialog')).getByRole('heading', { name: 'New run' })).toBeInTheDocument();
  });

  it('has the Planner icon button in the header, and it opens the planner as a sheet', async () => {
    renderShell();

    await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: 'Planner' }));

    expect(await screen.findByText('There is no backlog to talk to yet.')).toBeInTheDocument();
  });
});

describe('Shell at 1280 px', () => {
  mediaWidth(1280);

  it('keeps the list permanent, the New run button contained and the nav in the header', async () => {
    window.history.pushState(null, '', '/runs/run-1');
    renderShell();

    expect(await screen.findByText('Run one')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open the list of runs' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New run' })).toHaveClass('MuiButton-contained');
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
  });

  it('has the Planner button in the header, and it opens the planner beside the page', async () => {
    renderShell();

    await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: 'Planner' }));

    expect(await screen.findByText('There is no backlog to talk to yet.')).toBeInTheDocument();
  });
});

describe('hands over to the next active run', () => {
  const stamp = (key: string, name: string, updatedAt: string, state: RunSummary['state'] = 'working') => ({
    ...runSummary(),
    key,
    name,
    title: name,
    updatedAt,
    state,
    ...(state === 'done' ? { outcome: 'merged' as const } : {}),
  });
  const person = { code: 'NEEDS_ANSWERS', message: 'Needs answers', on: 'person' as const };

  async function openA(rows: RunSummary[], show = 'show=done&filter=fix'): Promise<void> {
    vi.mocked(listRuns).mockImplementation(listRunsFrom(rows));
    window.history.pushState(null, '', `/runs/a?${show}`);
    renderShell(<OpenRunPage />);
    await screen.findByText('Fix a');
    scrollPageDown();
  }

  const address = () => window.location.pathname + window.location.search;
  const flowOfA = (state: 'working' | 'done' | 'failed' | 'waiting', stateReason = null as typeof person | null) =>
    act(() => receive('flow', { key: 'a', view: flowView({ key: 'a', state, stateReason }) }));
  const others = [
    stamp('old', 'Fix old', '2026-01-01T10:00:00.000Z'),
    stamp('new', 'Fix new', '2026-02-01T10:00:00.000Z'),
    stamp('other', 'Other', '2026-03-01T10:00:00.000Z'),
  ];

  it('opens the top active run that matches the filter when the open run is done, and keeps the page where it is', async () => {
    await openA([stamp('a', 'Fix a', '2026-04-01T10:00:00.000Z', 'done'), ...others]);

    flowOfA('working');
    flowOfA('done');

    await waitFor(() => expect(address()).toBe('/runs/new?show=done&filter=fix'));
    expect(pageScroll()).toBeGreaterThan(0);
  });

  it('opens the next run when the open run failed and is still at the top of Active', async () => {
    await openA([stamp('a', 'Fix a', '2026-04-01T10:00:00.000Z', 'failed'), ...others], 'show=all&filter=fix');

    flowOfA('working');
    flowOfA('failed');

    await waitFor(() => expect(address()).toBe('/runs/new?show=all&filter=fix'));
  });

  it('stays on the run when no other run is active', async () => {
    await openA([stamp('a', 'Fix a', '2026-04-01T10:00:00.000Z', 'done')]);

    flowOfA('working');
    flowOfA('done');

    await waitFor(() => expect(listRuns).toHaveBeenCalledWith({ part: 'active', q: 'fix' }));
    expect(address()).toBe('/runs/a?show=done&filter=fix');
  });

  it('never hands over a run that was first seen finished', async () => {
    await openA([stamp('a', 'Fix a', '2026-04-01T10:00:00.000Z', 'done'), ...others]);

    flowOfA('done');
    flowOfA('done');

    await act(async () => {});
    expect(listRuns).not.toHaveBeenCalledWith({ part: 'active', q: 'fix' });
    expect(address()).toBe('/runs/a?show=done&filter=fix');
  });

  it('stays on a run that waits for a person', async () => {
    await openA([stamp('a', 'Fix a', '2026-04-01T10:00:00.000Z'), ...others], 'show=all&filter=fix');

    flowOfA('working');
    flowOfA('waiting', person);

    await act(async () => {});
    expect(listRuns).not.toHaveBeenCalledWith({ part: 'active', q: 'fix' });
    expect(address()).toBe('/runs/a?show=all&filter=fix');
  });
});
