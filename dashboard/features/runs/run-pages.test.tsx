import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '@contract/api';
import { listRuns } from '../../lib/endpoints/endpoints';
import { fakeIntersectionObserver } from '../../test/environment/intersection-observer';
import { runSummary } from '../../test/fixtures/fixtures';
import { listRunsFrom } from '../../test/fixtures/runs-page';
import { LiveBridgeProvider, useLiveActions } from '../shell';
import { LoadMoreRow } from './rows/load-more-row';
import { RunColumn } from './rows/run-column';
import { useRuns } from './use-runs';

vi.mock('../../lib/endpoints/endpoints', () => ({ listRuns: vi.fn(), removeRun: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

const intersection = fakeIntersectionObserver();

function Column() {
  const list = useRuns();
  return (
    <RunColumn
      {...list}
      onLoadMore={list.loadMore}
      selected=""
      onRetry={list.retry}
      onOpen={vi.fn()}
      onRemove={vi.fn()}
    />
  );
}

/** The paging of a part without the rows' own markup: a row costs more to render than a page costs to load. */
function Pages({ part }: { part: 'done' }) {
  const list = useRuns();
  const { showList } = useLiveActions();
  useEffect(() => showList(part, ''), [showList, part]);
  return (
    <>
      {list.runs.map((item) => (
        <p key={item.key}>{item.key}</p>
      ))}
      {list.next !== null ? <LoadMoreRow onLoadMore={list.loadMore} /> : null}
    </>
  );
}

const run = (key: string, overrides: Partial<RunSummary> = {}): RunSummary => ({
  ...runSummary(),
  key,
  name: key,
  title: key,
  ...overrides,
});
const merged = (n: number): RunSummary => run(`Merged ${n}`, { state: 'done', outcome: 'merged', status: 'done' });

/** Steps back one history entry and waits for the popstate that follows. */
async function back(): Promise<void> {
  await act(async () => {
    window.history.back();
    await new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
  });
}

function show(part: string): void {
  window.history.pushState(null, '', `/?show=${part}`);
}

describe('the run list by part and page', () => {
  it('Done loads its first page when chosen and the next when the list is scrolled to its end', async () => {
    const rows = [run('Working'), ...Array.from({ length: 45 }, (_, n) => merged(n))];
    vi.mocked(listRuns).mockImplementation(listRunsFrom(rows));
    render(<Pages part="done" />, { wrapper: LiveBridgeProvider });
    await act(async () => {});

    expect(screen.getByText('Merged 19')).toBeInTheDocument();
    expect(screen.queryByText('Merged 20')).not.toBeInTheDocument();
    expect(screen.queryByText('Working')).not.toBeInTheDocument();
    expect(listRuns).toHaveBeenCalledWith({ part: 'done', q: '' });

    intersection.scrollIntoView();
    await act(async () => {});

    expect(screen.getByText('Merged 39')).toBeInTheDocument();
    expect(screen.getByText('Merged 0')).toBeInTheDocument();
    expect(listRuns).toHaveBeenLastCalledWith({ part: 'done', q: '', cursor: '20' });

    intersection.scrollIntoView();
    await act(async () => {});

    expect(screen.getByText('Merged 44')).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });

  it('the tab counts come from the server', async () => {
    vi.mocked(listRuns).mockResolvedValue({
      runs: [run('Working')],
      counts: { active: 3, 'needs-you': 0, working: 3, done: 232, planned: 7, all: 235 },
      otherMatches: 0,
      next: null,
      previous: null,
    });
    show('active');

    render(<Column />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByRole('button', { name: 'Active 3' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done 232' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All 235' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Planned 7' })).toBeInTheDocument();
  });

  it('a planned run shows only under Planned and in no other tab or count', async () => {
    const planned = run('Planned task', {
      state: 'waiting',
      status: 'waiting',
      stateReason: { code: 'NOT_STARTED', message: 'Waits for f95', on: 'backlog' },
    });
    vi.mocked(listRuns).mockImplementation(listRunsFrom([run('Active task'), planned]));
    show('active');
    const { unmount } = render(<Column />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText('Active task')).toBeInTheDocument();
    expect(screen.queryByText('Planned task')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Active 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Planned 1' })).toBeInTheDocument();
    unmount();

    show('planned');
    render(<Column />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText('Planned task')).toBeInTheDocument();
    expect(screen.queryByText('Active task')).not.toBeInTheDocument();
  });

  describe('the part and the filter in the address', () => {
    const rows = [run('Auth fix'), run('Other task')];

    it('choosing Done is a history entry, and Back returns to the previous part', async () => {
      const user = userEvent.setup({ delay: null });
      vi.mocked(listRuns).mockImplementation(listRunsFrom(rows));
      show('active');
      render(<Column />, { wrapper: LiveBridgeProvider });

      await user.click(await screen.findByRole('button', { name: /^Done/ }));
      expect(window.location.search).toBe('?show=done');

      await back();
      expect(window.location.search).toBe('?show=active');
      expect(screen.getByRole('button', { name: /^Active/ })).toHaveAttribute('aria-pressed', 'true');
    });

    it('fills the field from ?filter= and filters the list', async () => {
      vi.mocked(listRuns).mockImplementation(listRunsFrom(rows));
      window.history.pushState(null, '', '/?filter=auth');
      render(<Column />, { wrapper: LiveBridgeProvider });

      expect(await screen.findByText('Auth fix')).toBeInTheDocument();
      expect(screen.getByPlaceholderText('Filter runs')).toHaveValue('auth');
      expect(screen.queryByText('Other task')).not.toBeInTheDocument();
    });

    it('typing filters live and writes the address only on Enter or on leaving the field', async () => {
      const user = userEvent.setup({ delay: null });
      vi.mocked(listRuns).mockImplementation(listRunsFrom(rows));
      show('active');
      render(<Column />, { wrapper: LiveBridgeProvider });
      const field = await screen.findByPlaceholderText('Filter runs');

      await user.type(field, 'auth');
      expect(window.location.search).toBe('?show=active');
      expect(screen.queryByText('Other task')).not.toBeInTheDocument();

      await user.type(field, '{Enter}');
      expect(window.location.search).toBe('?show=active&filter=auth');

      await user.clear(field);
      await user.tab();
      expect(window.location.search).toBe('?show=active');
    });

    it('Back puts the previous filter text in the field', async () => {
      const user = userEvent.setup({ delay: null });
      vi.mocked(listRuns).mockImplementation(listRunsFrom(rows));
      show('active');
      render(<Column />, { wrapper: LiveBridgeProvider });
      const field = await screen.findByPlaceholderText('Filter runs');

      await user.type(field, 'auth{Enter}');
      expect(field).toHaveValue('auth');

      await back();
      expect(field).toHaveValue('');
    });
  });
});
