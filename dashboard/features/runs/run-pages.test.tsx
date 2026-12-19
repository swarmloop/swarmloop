import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '@contract/api';
import { listRuns } from '../../lib/endpoints/endpoints';
import { runSummary } from '../../test/fixtures/fixtures';
import { getBacklogFigures } from '../../lib/endpoints/backlog-endpoints';
import { backlogFiguresView } from '../../test/fixtures/backlog-figures-fixtures';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { listRunsFrom } from '../../test/fixtures/runs-page';
import { LiveBridgeProvider } from '../shell';
import { RunColumn } from './rows/run-column';
import { useRuns } from './use-runs';

vi.mock('../../lib/endpoints/endpoints', () => ({ listRuns: vi.fn(), removeRun: vi.fn() }));
vi.mock('../../lib/endpoints/backlog-endpoints', () => ({ getBacklogFigures: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

function Column() {
  const list = useRuns();
  return <RunColumn now={list.now} error={list.error} selected="" onRetry={list.retry} onNew={vi.fn()} onOpen={vi.fn()} onRemove={vi.fn()} />;
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

beforeEach(() => {
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
});

const run = (key: string, overrides: Partial<RunSummary> = {}): RunSummary => ({
  ...runSummary(),
  backlog: { name: 'inshop-crm-legacy-rewrite', milestone: 2 },
  key,
  name: key,
  title: key,
  ...overrides,
});

describe('the run column', () => {
  it('asks the server for the active runs only and shows the selected backlog\'s counts', async () => {
    vi.mocked(listRuns).mockResolvedValue({
      runs: [run('Working')],
      counts: { active: 3, 'needs-you': 0, working: 3, done: 232, planned: 7, all: 235 },
      otherMatches: 0,
      next: null,
      previous: null,
    });

    render(<Column />, { wrapper: Wrapper });

    expect(await screen.findByRole('heading', { name: 'Active runs 1' })).toBeInTheDocument();
    const { tasks } = backlogFiguresView().backlogs[0].scope.all;
    expect(await screen.findByRole('link', { name: `Done ${tasks.merged}` })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: `Planned ${tasks.waiting}` })).toBeInTheDocument();
    expect(listRuns).toHaveBeenCalledWith({ part: 'active', q: '' });
  });

  it('a planned run shows in no list and in no count', async () => {
    const planned = run('Planned task', {
      state: 'waiting',
      status: 'waiting',
      stateReason: { code: 'NOT_STARTED', message: 'Waits for f95', on: 'backlog' },
    });
    vi.mocked(listRuns).mockImplementation(listRunsFrom([run('Active task'), planned]));

    render(<Column />, { wrapper: Wrapper });

    expect(await screen.findByText('Active task')).toBeInTheDocument();
    expect(screen.queryByText('Planned task')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Active runs 1' })).toBeInTheDocument();
  });
});
