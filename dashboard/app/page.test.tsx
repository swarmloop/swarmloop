import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadinessProvider } from '../features/readiness';
import { Shell } from '../features/shell';
import { getBacklog, getBacklogChat, getBacklogFigures, listBacklogs } from '../lib/endpoints/backlog-endpoints';
import { getFlow, getOverview, getReadiness, getSession, listRuns } from '../lib/endpoints/endpoints';
import { receive } from '../test/environment/fake-socket';
import { runSummary } from '../test/fixtures/fixtures';
import { backlogChatView, backlogView } from '../test/fixtures/backlog-fixtures';
import { backlogFiguresView } from '../test/fixtures/backlog-figures-fixtures';
import { listRunsFrom, runsMessage } from '../test/fixtures/runs-page';
import { overviewView } from '../test/fixtures/overview-fixtures';
import { QueryWrapper } from '../test/render/query-wrapper';
import HomePage from './page';

vi.mock('../lib/endpoints/endpoints', () => ({
  getReadiness: vi.fn(),
  listRuns: vi.fn(),
  getFlow: vi.fn(),
  getOverview: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({
  listBacklogs: vi.fn(),
  getBacklogFigures: vi.fn(),
  getBacklog: vi.fn(),
  getBacklogChat: vi.fn(),
}));
vi.mock('../lib/live', async () => (await import('../test/environment/fake-socket')).fakeLive());

beforeEach(() => {
  vi.mocked(listRuns).mockImplementation(listRunsFrom([]));
  vi.mocked(getFlow).mockReset();
  vi.mocked(getOverview).mockResolvedValue(overviewView());
  vi.mocked(listBacklogs).mockResolvedValue([]);
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
  vi.mocked(getBacklog).mockImplementation(async (name) => backlogView({ name, owner: 'ada' }));
  vi.mocked(getBacklogChat).mockResolvedValue(backlogChatView());
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
});

function renderPage(): void {
  render(
    <Shell onNewRun={vi.fn()}>
      <ReadinessProvider>
        <HomePage />
      </ReadinessProvider>
    </Shell>,
    { wrapper: QueryWrapper },
  );
}

describe('HomePage', () => {
  it('offers Connect in the empty state', async () => {
    vi.mocked(getReadiness).mockResolvedValue({ items: [], changedAt: null });
    renderPage();
    act(() => receive('runs', runsMessage([])));
    expect(await screen.findByRole('link', { name: 'Connect GitHub or GitLab' })).toHaveAttribute(
      'href',
      '/connections',
    );
  });
});

describe('HomePage readiness', () => {
  it('shows the panel at the top, with the empty state, while an item fails', async () => {
    vi.mocked(getReadiness).mockResolvedValue({
      items: [{ id: 'docker', status: 'fail', line: 'docker is not running', short: 'down', action: 'start Docker' }],
      changedAt: null,
    });
    renderPage();
    act(() => receive('runs', runsMessage([])));
    const panel = await screen.findByRole('region', { name: 'Readiness' });
    const empty = await screen.findByText(/No runs yet/);
    expect(panel).toHaveAttribute('id', 'readiness');
    expect(panel.compareDocumentPosition(empty) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('HomePage run line', () => {
  beforeEach(() => {
    vi.mocked(getReadiness).mockResolvedValue({ items: [], changedAt: null });
  });

  it('shows a skeleton and no empty text or connect button until the runs are loaded', async () => {
    renderPage();

    expect(screen.getAllByTestId('overview-placeholder')).not.toHaveLength(0);
    expect(screen.queryByText(/No runs yet/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Connect / })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: 'Sales pipeline' })).toBeInTheDocument();
    expect(screen.queryByTestId('overview-placeholder')).not.toBeInTheDocument();
  });

  it('counts runs the way the list does: a subtask is never counted on its own', async () => {
    const run = (key: string, overrides: Partial<ReturnType<typeof runSummary>>) => ({
      ...runSummary(),
      key,
      name: key,
      title: key,
      ...overrides,
    });
    const runs = [
      run('working', { state: 'working', status: 'running' }),
      run('idle-1', { state: 'waiting', status: 'waiting' }),
      run('idle-2', { state: 'waiting', status: 'waiting' }),
      run('failed', { state: 'failed', status: 'failed' }),
      ...Array.from({ length: 190 }, (_, n) =>
        run(`merged-${n}`, { state: 'done', outcome: 'merged', status: 'done' }),
      ),
      run('epic', { state: 'done', outcome: 'merged', status: 'done' }),
      run('epic-task', { state: 'waiting', status: 'waiting', parentKey: 'epic' }),
    ];
    vi.mocked(listRuns).mockImplementation(listRunsFrom(runs));
    renderPage();
    act(() => receive('runs', runsMessage(runs)));

    await screen.findByRole('heading', { level: 1, name: 'Sales pipeline' });
    expect(screen.queryByText('epic-task')).not.toBeInTheDocument();
    expect(screen.queryByText(/No runs yet/)).not.toBeInTheDocument();
  });
});
