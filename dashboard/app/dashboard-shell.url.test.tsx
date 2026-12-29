import type { ReactNode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getBacklog,
  getBacklogChat,
  getBacklogFigures,
  getRepositoryMain,
  listBacklogs,
} from '../lib/endpoints/backlog-endpoints';
import {
  getFlow,
  getReadiness,
  getSession,
  getStep,
  listProjects,
  listRemote,
  listRuns,
} from '../lib/endpoints/endpoints';
import { BacklogScreen } from '../features/backlogs';
import { RunScreen } from '../features/run';
import { backlogFiguresFor } from '../test/fixtures/backlog-figures-fixtures';
import { backlogChatView, backlogView, summaryOf, task } from '../test/fixtures/backlog-fixtures';
import type { RunSummary } from '@contract/api';
import { flowView, runSummary as plainRunSummary } from '../test/fixtures/fixtures';
import { fakeIntersectionObserver } from '../test/environment/intersection-observer';
import { QueryWrapper } from '../test/render/query-wrapper';
import { listRunsFrom } from '../test/fixtures/runs-page';
import { mediaWidth } from '../test/environment/viewport';
import { DashboardShell } from './dashboard-shell';

/** A run of the backlog the shell selects by default, so the panel lists it. */
const runSummary = (): RunSummary => ({
  ...plainRunSummary(),
  backlog: { name: 'inshop-crm-legacy-rewrite', milestone: 2 },
});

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
  getFlow: vi.fn(),
  getStep: vi.fn(),
  getStepEvents: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({
  listBacklogs: vi.fn(),
  getBacklog: vi.fn(),
  getBacklogChat: vi.fn(),
  getBacklogFigures: vi.fn(),
  getRepositoryMain: vi.fn(),
  createBacklog: vi.fn(),
}));
vi.mock('../lib/live', async () => (await import('../test/environment/fake-socket')).fakeLive());

const theme = createTheme({ cssVariables: true, colorSchemes: { light: true, dark: true } });

function renderShell(children: ReactNode): () => void {
  return render(
    <ThemeProvider theme={theme}>
      <QueryWrapper>
        <DashboardShell>{children}</DashboardShell>
      </QueryWrapper>
    </ThemeProvider>,
  ).unmount;
}

function backlogWith(title: string) {
  return backlogView({
    name: 'b',
    tasks: [task({ slug: 't1', title: 'Task one' }), task({ slug: 't2', title })],
  });
}

beforeEach(() => {
  vi.mocked(getReadiness).mockResolvedValue({ items: [], changedAt: '2026-01-01T00:00:00.000Z' });
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
  vi.mocked(listProjects).mockResolvedValue({ projects: [] });
  vi.mocked(listRemote).mockResolvedValue({
    repositories: [],
    owners: [],
    reason: null,
    allowedNames: [],
    loading: false,
    error: null,
  });
  vi.mocked(listRuns).mockImplementation(listRunsFrom([{ ...runSummary(), status: 'done', state: 'waiting' }]));
  vi.mocked(listBacklogs).mockResolvedValue([summaryOf(backlogWith('Task two'))]);
  vi.mocked(getBacklog).mockResolvedValue(backlogWith('Task two'));
  vi.mocked(getBacklogChat).mockResolvedValue(backlogChatView());
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresFor(['b']));
  vi.mocked(getRepositoryMain).mockRejectedValue(new Error('offline'));
});

fakeIntersectionObserver();

describe('The shell around the backlog page, with several view states in one URL', () => {
  mediaWidth(1280);

  const url = '/backlogs/b/chat?milestone=2&planner=b';

  async function shown(milestone: string): Promise<void> {
    expect(await screen.findByRole('heading', { name: milestone, hidden: true })).toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: 'Planner chat', selected: true, hidden: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close panel' })).toBeInTheDocument();
  }

  it('opens the tab and the milestone from the URL and writes both back, through Back as well', async () => {
    const user = userEvent.setup({ delay: null });
    window.history.pushState(null, '', url);
    renderShell(<BacklogScreen name="b" />);
    await shown('Reports');

    await user.click(screen.getByRole('tab', { name: /^Tasks/, hidden: true }));

    expect(window.location.pathname).toBe('/backlogs/b');
    expect(window.location.search).toBe('?milestone=2&planner=b');
    expect(await screen.findByRole('tab', { name: /^Tasks/, selected: true, hidden: true })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^M1 · /, hidden: true }));

    expect(window.location.search).toBe('?milestone=1&planner=b');
    expect(await screen.findByRole('heading', { name: 'Sales pipeline', hidden: true })).toBeInTheDocument();

    window.history.back();
    await waitFor(() => expect(window.location.search).toBe('?milestone=2&planner=b'));
    expect(await screen.findByRole('heading', { name: 'Reports', hidden: true })).toBeInTheDocument();
    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/backlogs/b/chat'));
    await shown('Reports');
  });

  it('shows the same states with the current data after a refresh', async () => {
    window.history.pushState(null, '', url);
    const unmount = renderShell(<BacklogScreen name="b" />);
    await shown('Reports');
    unmount();

    const figures = backlogFiguresFor(['b']);
    figures.backlogs[0].scope.milestones[2].title = 'Reports renamed';
    vi.mocked(getBacklogFigures).mockResolvedValue(figures);
    renderShell(<BacklogScreen name="b" />);

    await shown('Reports renamed');
    expect(screen.queryByRole('heading', { name: 'Reports', hidden: true })).not.toBeInTheDocument();
    expect(window.location.pathname + window.location.search).toBe(url);
  });
});

describe('An old run address with the `in` word of another backlog', () => {
  mediaWidth(1280);

  /** The run column of the shell, which lists the selected backlog's active runs. */
  const runColumn = () => within(screen.getByText(/^Active runs/).closest('.MuiDrawer-paper') as HTMLElement);

  beforeEach(() => {
    vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresFor(['b', 'billing']));
    // The run's step read stays pending: these cases are about the header and the run column.
    vi.mocked(getStep).mockReturnValue(new Promise<never>(() => undefined));
  });

  it('shows a run its own backlog in the header and the run column, takes the word out with no history entry, and Back returns', async () => {
    vi.mocked(listRuns).mockImplementation(
      listRunsFrom([
        {
          ...runSummary(),
          key: 'run-1',
          title: 'Run one',
          backlog: { name: 'billing', milestone: 2 },
          status: 'running',
          state: 'working',
        },
      ]),
    );
    vi.mocked(getFlow).mockResolvedValue(
      flowView({ key: 'run-1', title: 'Run one', backlog: { name: 'billing', milestone: 2 } }),
    );
    window.history.pushState(null, '', '/');
    window.history.pushState(null, '', '/runs/run-1?in=b');
    const entries = window.history.length;
    renderShell(<RunScreen runKey="run-1" />);

    expect(await screen.findByRole('button', { name: 'billing' })).toBeInTheDocument();
    expect(await runColumn().findByText('Run one')).toBeInTheDocument();
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(window.location.pathname).toBe('/runs/run-1');
    expect(window.history.length).toBe(entries);

    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/'));
  });

  it('shows a part the backlog of its epic in the header, and takes the word out', async () => {
    vi.mocked(listRuns).mockImplementation(
      listRunsFrom([
        {
          ...runSummary(),
          key: 'run-1',
          title: 'Run one',
          backlog: { name: 'billing', milestone: 2 },
          status: 'running',
          state: 'working',
        },
      ]),
    );
    vi.mocked(getFlow).mockResolvedValue(
      flowView({ key: 'part-1', title: 'Part one', parentKey: 'run-1', epicBacklog: 'billing' }),
    );
    window.history.pushState(null, '', '/');
    window.history.pushState(null, '', '/runs/part-1?in=b');
    const entries = window.history.length;
    renderShell(<RunScreen runKey="part-1" />);

    expect(await screen.findByRole('button', { name: 'billing' })).toBeInTheDocument();
    expect(await runColumn().findByText('Run one')).toBeInTheDocument();
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(window.location.pathname).toBe('/runs/part-1');
    expect(window.history.length).toBe(entries);

    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/'));
  });
});
