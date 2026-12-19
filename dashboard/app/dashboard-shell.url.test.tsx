import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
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
  getStepEvents,
  listProjects,
  listRemote,
  listRuns,
} from '../lib/endpoints/endpoints';
import { BacklogScreen } from '../features/backlogs';
import { RunScreen } from '../features/run';
import { backlogFiguresFor } from '../test/fixtures/backlog-figures-fixtures';
import { backlogChatView, backlogView, summaryOf, task } from '../test/fixtures/backlog-fixtures';
import type { RunSummary } from '@contract/api';
import { flowView, runSummary as plainRunSummary, stepView, visitView } from '../test/fixtures/fixtures';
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

const phases = [
  {
    phase: 'implementation',
    steps: [
      { name: 'plan', status: 'done', current: false, attempts: 2 },
      { name: 'implement', status: 'done', current: false, attempts: 1 },
    ],
  },
];

function runFlow(text: string) {
  return flowView({
    status: 'done',
    phases,
    brief: { text, planned: false, instructions: [], task: null, plannerChange: null },
  });
}

function backlogWith(title: string) {
  return backlogView({
    name: 'b',
    tasks: [task({ slug: 't1', title: 'Task one' }), task({ slug: 't2', title })],
  });
}

beforeEach(() => {
  vi.mocked(getReadiness).mockResolvedValue({ items: [], checkedAt: '2026-01-01T00:00:00.000Z' });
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
  vi.mocked(getFlow).mockResolvedValue(runFlow('Add the **card** form.'));
  vi.mocked(getStepEvents).mockResolvedValue({ events: [], next: null });
  vi.mocked(getStep).mockImplementation((_key, step) =>
    Promise.resolve(
      step === 'plan'
        ? stepView({
            step,
            descriptor: { name: step, kind: 'agent' },
            visits: [visitView({ id: 1, attempt: 1 }), visitView({ id: 2, attempt: 2 })],
          })
        : stepView({ step, descriptor: { name: step, kind: 'agent' } }),
    ),
  );
  vi.mocked(listBacklogs).mockResolvedValue([summaryOf(backlogWith('Task two'))]);
  vi.mocked(getBacklog).mockResolvedValue(backlogWith('Task two'));
  vi.mocked(getBacklogChat).mockResolvedValue(backlogChatView());
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresFor(['b']));
  vi.mocked(getRepositoryMain).mockRejectedValue(new Error('offline'));
});

fakeIntersectionObserver();

describe('The shell around the run page, with several view states in one URL', () => {
  mediaWidth(1280);

  const url = '/runs/run-1/plan/1?brief=run-1';

  async function shown(): Promise<void> {
    expect(await screen.findByText('card', { selector: 'strong' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '1', hidden: true })).toHaveClass('MuiButton-outlined');
    expect(screen.getByRole('button', { name: '2', hidden: true })).not.toHaveClass('MuiButton-outlined');
  }

  it('shows the step with its attempt, the brief together, and keeps them through a step pick, Back and Forward', async () => {
    const user = userEvent.setup({ delay: null });
    window.history.pushState(null, '', url);
    renderShell(<RunScreen runKey="run-1" />);
    await shown();

    await user.click(screen.getByRole('button', { name: /^implement/, hidden: true }));

    expect(window.location.pathname).toBe('/runs/run-1/implement');
    expect(window.location.search).toBe('?brief=run-1');
    await waitFor(() => expect(screen.queryByRole('button', { name: '2', hidden: true })).not.toBeInTheDocument());
    expect(screen.getByText('card', { selector: 'strong' })).toBeInTheDocument();

    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/runs/run-1/plan/1'));
    await shown();

    window.history.forward();
    await waitFor(() => expect(window.location.pathname).toBe('/runs/run-1/implement'));
    await waitFor(() => expect(screen.queryByRole('button', { name: '2', hidden: true })).not.toBeInTheDocument());
    expect(window.location.search).toBe('?brief=run-1');
  });

  it('shows the same states with the current data after a refresh', async () => {
    window.history.pushState(null, '', url);
    const unmount = renderShell(<RunScreen runKey="run-1" />);
    await shown();
    unmount();

    vi.mocked(getFlow).mockResolvedValue(runFlow('Add the **wallet** form.'));
    renderShell(<RunScreen runKey="run-1" />);

    expect(await screen.findByText('wallet', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.queryByText('card', { selector: 'strong' })).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '1', hidden: true })).toHaveClass('MuiButton-outlined');
    expect(window.location.pathname + window.location.search).toBe(url);
  });
});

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
