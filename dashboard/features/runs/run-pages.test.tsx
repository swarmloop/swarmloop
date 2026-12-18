import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '@contract/api';
import { listRuns } from '../../lib/endpoints/endpoints';
import { runSummary } from '../../test/fixtures/fixtures';
import { listRunsFrom } from '../../test/fixtures/runs-page';
import { LiveBridgeProvider } from '../shell';
import { RunColumn } from './rows/run-column';
import { useRuns } from './use-runs';

vi.mock('../../lib/endpoints/endpoints', () => ({ listRuns: vi.fn(), removeRun: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

function Column() {
  const list = useRuns();
  return <RunColumn now={list.now} error={list.error} selected="" onRetry={list.retry} onOpen={vi.fn()} onRemove={vi.fn()} />;
}

const run = (key: string, overrides: Partial<RunSummary> = {}): RunSummary => ({
  ...runSummary(),
  key,
  name: key,
  title: key,
  ...overrides,
});

describe('the run column', () => {
  it('asks the server for the active runs only and shows its counts', async () => {
    vi.mocked(listRuns).mockResolvedValue({
      runs: [run('Working')],
      counts: { active: 3, 'needs-you': 0, working: 3, done: 232, planned: 7, all: 235 },
      otherMatches: 0,
      next: null,
      previous: null,
    });

    render(<Column />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByRole('heading', { name: 'Active runs 3' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Done 232' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Planned 7' })).toBeInTheDocument();
    expect(listRuns).toHaveBeenCalledWith({ part: 'active', q: '' });
  });

  it('a planned run shows in no section and in no count but Planned', async () => {
    const planned = run('Planned task', {
      state: 'waiting',
      status: 'waiting',
      stateReason: { code: 'NOT_STARTED', message: 'Waits for f95', on: 'backlog' },
    });
    vi.mocked(listRuns).mockImplementation(listRunsFrom([run('Active task'), planned]));

    render(<Column />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText('Active task')).toBeInTheDocument();
    expect(screen.queryByText('Planned task')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Active runs 1' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Planned 1' })).toBeInTheDocument();
  });
});
