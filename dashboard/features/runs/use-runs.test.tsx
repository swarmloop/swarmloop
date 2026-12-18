import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listRuns, removeRun } from '../../lib/endpoints/endpoints';
import { receive } from '../../test/environment/fake-socket';
import { runSummary } from '../../test/fixtures/fixtures';
import { runsPage } from '../../test/fixtures/runs-page';
import { LiveBridgeProvider, useLiveActions } from '../shell';
import { etaText } from '../../lib/format/eta-words';
import { useRuns } from './use-runs';

vi.mock('../../lib/endpoints/endpoints', () => ({ listRuns: vi.fn(), removeRun: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

function Probe() {
  const { runs, error, connected, removeRun } = useRuns();
  return (
    <div>
      <p>{connected ? 'live' : 'offline'}</p>
      {error ? <p>{error}</p> : null}
      {runs.map((run) => (
        <div key={run.key}>
          <p>{run.name}</p>
          <button type="button" onClick={() => void removeRun(run.key)}>
            Remove {run.name}
          </button>
        </div>
      ))}
    </div>
  );
}

describe('useRuns', () => {
  it('shows the runs from GET /runs on mount', async () => {
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary()], { part: 'active' }));

    render(<Probe />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText('Run one')).toBeInTheDocument();
    expect(listRuns).toHaveBeenCalledWith({ part: 'active', q: '' });
  });

  it('replaces the list with a runs socket event', async () => {
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary()], { part: 'active' }));
    render(<Probe />, { wrapper: LiveBridgeProvider });
    await screen.findByText('Run one');

    act(() => receive('runs', runsPage([{ ...runSummary(), key: 'run-2', name: 'Run two' }], { part: 'active' })));

    expect(await screen.findByText('Run two')).toBeInTheDocument();
    expect(screen.queryByText('Run one')).not.toBeInTheDocument();
  });

  it('shows the message of a rejected Error', async () => {
    vi.mocked(listRuns).mockRejectedValue(new Error('boom'));

    render(<Probe />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText('boom')).toBeInTheDocument();
  });

  it('lists again on retry, clears the error and is loaded once a list arrived', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(listRuns)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(runsPage([runSummary()], { part: 'active' }));
    function RetryProbe() {
      const { runs, loaded, error, retry } = useRuns();
      return (
        <div>
          <p>{loaded ? 'loaded' : 'not loaded'}</p>
          {error ? <p>{error}</p> : null}
          {runs.map((run) => (
            <p key={run.key}>{run.name}</p>
          ))}
          <button type="button" onClick={retry}>
            Retry
          </button>
        </div>
      );
    }
    render(<RetryProbe />, { wrapper: LiveBridgeProvider });
    expect(await screen.findByText('boom')).toBeInTheDocument();
    expect(screen.getByText('not loaded')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Run one')).toBeInTheDocument();
    expect(screen.queryByText('boom')).not.toBeInTheDocument();
    expect(screen.getByText('loaded')).toBeInTheDocument();
  });

  it('says the api is not reachable when the rejection is not an Error', async () => {
    vi.mocked(listRuns).mockRejectedValue('down');

    render(<Probe />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText('api is not reachable')).toBeInTheDocument();
  });

  it('shows live on connect and offline on disconnect', async () => {
    vi.mocked(listRuns).mockResolvedValue(runsPage([], { part: 'active' }));
    render(<Probe />, { wrapper: LiveBridgeProvider });
    expect(screen.getByText('offline')).toBeInTheDocument();

    act(() => receive('connect'));
    expect(screen.getByText('live')).toBeInTheDocument();

    act(() => receive('disconnect'));
    expect(screen.getByText('offline')).toBeInTheDocument();
  });

  it('sends DELETE for a removed run and drops its row', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary()], { part: 'active' }));
    vi.mocked(removeRun).mockResolvedValue({ key: 'run-1' });
    render(<Probe />, { wrapper: LiveBridgeProvider });
    await user.click(await screen.findByRole('button', { name: 'Remove Run one' }));

    await waitFor(() => expect(screen.queryByText('Run one')).not.toBeInTheDocument());
    expect(removeRun).toHaveBeenCalledWith('run-1');
  });

  it('keeps a run that arrives while the DELETE is pending', async () => {
    const user = userEvent.setup({ delay: null });
    let finish: (() => void) | undefined;
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary()], { part: 'active' }));
    vi.mocked(removeRun).mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({ key: 'run-1' });
      }),
    );
    render(<Probe />, { wrapper: LiveBridgeProvider });
    await user.click(await screen.findByRole('button', { name: 'Remove Run one' }));

    act(() =>
      receive('runs', runsPage([runSummary(), { ...runSummary(), key: 'run-2', name: 'Run two' }], { part: 'active' })),
    );
    await act(async () => {
      finish?.();
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.queryByText('Run one')).not.toBeInTheDocument());
    expect(screen.getByText('Run two')).toBeInTheDocument();
  });
});

describe('useRuns clock', () => {
  function NowProbe() {
    const { now } = useRuns();
    return <p data-testid="now">{now}</p>;
  }
  const shown = () => Number(screen.getByTestId('now').textContent);

  async function renderAt(status: string): Promise<void> {
    vi.useFakeTimers();
    vi.mocked(listRuns).mockResolvedValue(runsPage([{ ...runSummary(), status }], { part: 'active' }));
    render(<NowProbe />, { wrapper: LiveBridgeProvider });
    await act(async () => {});
  }

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('moves the time on every second while a run works', async () => {
    await renderAt('running');
    const start = shown();

    act(() => vi.advanceTimersByTime(1000));

    expect(shown() - start).toBe(1000);
  });

  it('moves the time on every second for a working row of the left list while another view is held', async () => {
    vi.useFakeTimers();
    vi.mocked(listRuns).mockResolvedValue(runsPage([], { part: 'done' }));
    function DoneNow() {
      const { showList } = useLiveActions();
      useEffect(() => showList('done', ''), [showList]);
      return <NowProbe />;
    }
    render(<DoneNow />, { wrapper: LiveBridgeProvider });
    await act(async () => {});
    act(() => receive('runs', runsPage([{ ...runSummary(), status: 'running' }], { part: 'active' })));
    const start = shown();

    act(() => vi.advanceTimersByTime(1000));

    expect(shown() - start).toBe(1000);
  });

  it('keeps moving the time on when no run works, so relative times and day headers do not freeze', async () => {
    await renderAt('waiting');
    const start = shown();

    act(() => vi.advanceTimersByTime(2 * 60_000));

    expect(shown() - start).toBeGreaterThanOrEqual(60_000);
  });

  it('counts an estimate down as the clock moves, with no new request', async () => {
    vi.useFakeTimers();
    const doneAt = new Date(Date.now() + 25 * 60_000).toISOString();
    vi.mocked(listRuns).mockClear();
    vi.mocked(listRuns).mockResolvedValue(
      runsPage([{ ...runSummary(), status: 'running', eta: { leftMs: 25 * 60_000, doneAt } }], { part: 'active' }),
    );
    function EtaProbe() {
      const { runs, now } = useRuns();
      return <p data-testid="eta">{runs[0]?.eta ? etaText(runs[0].eta, now).text : ''}</p>;
    }
    render(<EtaProbe />, { wrapper: LiveBridgeProvider });
    await act(async () => {});
    expect(screen.getByTestId('eta')).toHaveTextContent('~25m left');
    const requests = vi.mocked(listRuns).mock.calls.length;

    act(() => vi.advanceTimersByTime(10 * 60_000));

    expect(screen.getByTestId('eta')).toHaveTextContent('~15m left');
    expect(vi.mocked(listRuns).mock.calls.length).toBe(requests);
  });
});

describe('useRuns on a reconnect', () => {
  const finished = {
    ...runSummary(),
    key: 'run-9',
    name: 'Run nine',
    title: 'Run nine',
    state: 'done' as const,
    outcome: 'merged' as const,
  };

  function ShownProbe() {
    const { runs } = useRuns();
    const { showList } = useLiveActions();
    useEffect(() => showList('done', 'nine'), [showList]);
    return (
      <div>
        {runs.map((run) => (
          <p key={run.key}>{run.name}</p>
        ))}
      </div>
    );
  }

  async function shown(): Promise<void> {
    vi.mocked(listRuns).mockReset();
    vi.mocked(listRuns).mockResolvedValue(runsPage([], { part: 'done' }));
    render(<ShownProbe />, { wrapper: LiveBridgeProvider });
    await waitFor(() => expect(listRuns).toHaveBeenCalledWith({ part: 'done', q: 'nine' }));
    vi.mocked(listRuns).mockClear();
    act(() => receive('connect'));
    await waitFor(() => expect(listRuns).toHaveBeenCalledWith({ part: 'done', q: 'nine' }));
    await act(async () => {});
    vi.mocked(listRuns).mockClear();
  }

  it('reads the shown part and filter again and shows the answer', async () => {
    await shown();
    vi.mocked(listRuns).mockResolvedValue(runsPage([finished], { part: 'done' }));

    act(() => receive('disconnect'));
    act(() => receive('connect'));

    expect(await screen.findByText('Run nine')).toBeInTheDocument();
    expect(listRuns).toHaveBeenCalledWith({ part: 'done', q: 'nine' });
  });

  it('reads again when the disconnect and the connect fall in one render batch', async () => {
    await shown();

    act(() => {
      receive('disconnect');
      receive('connect');
    });

    await waitFor(() => expect(listRuns).toHaveBeenCalledWith({ part: 'done', q: 'nine' }));
  });

  it('reads the shown part and filter again on the first connect', async () => {
    vi.mocked(listRuns).mockReset();
    vi.mocked(listRuns).mockResolvedValue(runsPage([], { part: 'done' }));
    render(<ShownProbe />, { wrapper: LiveBridgeProvider });
    await waitFor(() => expect(listRuns).toHaveBeenCalledWith({ part: 'done', q: 'nine' }));
    await act(async () => {});
    vi.mocked(listRuns).mockClear();
    vi.mocked(listRuns).mockResolvedValue(runsPage([finished], { part: 'done' }));

    act(() => receive('connect'));

    expect(await screen.findByText('Run nine')).toBeInTheDocument();
    expect(listRuns).toHaveBeenCalledWith({ part: 'done', q: 'nine' });
  });
});

describe('useRuns on a held query with filters', () => {
  const query = {
    part: 'done' as const,
    q: 'nine',
    cursor: 'c1',
    backlog: 'shop',
    outcome: 'merged' as const,
    ended: { from: '2026-11-01T00:00:00.000Z', to: null },
  };
  const row = { ...runSummary(), key: 'run-9', name: 'Run nine', state: 'done' as const, outcome: 'merged' as const };

  function QueryProbe() {
    const { runs, counts, previous, next } = useRuns();
    const { showList } = useLiveActions();
    useEffect(() => {
      const { part, q, cursor, ...filters } = query;
      showList(part, q, filters, cursor);
    }, [showList]);
    return (
      <div>
        <p>
          done {counts.done} previous {previous ?? 'none'} next {next ?? 'none'}
        </p>
        {runs.map((run) => (
          <p key={run.key}>{run.name}</p>
        ))}
      </div>
    );
  }

  const answer = (done: number, rows = [row]) => ({
    ...runsPage(rows, { part: 'done' }),
    counts: { ...runsPage(rows, { part: 'done' }).counts, done },
    previous: 'newer',
    next: 'older',
  });

  async function shown(): Promise<void> {
    vi.mocked(listRuns).mockReset();
    vi.mocked(listRuns).mockResolvedValue(answer(7));
    render(<QueryProbe />, { wrapper: LiveBridgeProvider });
    expect(await screen.findByText('Run nine')).toBeInTheDocument();
    vi.mocked(listRuns).mockClear();
  }

  it('asks for the whole held query and exposes both cursors', async () => {
    await shown();
    act(() => receive('connect'));

    await waitFor(() => expect(listRuns).toHaveBeenCalledWith(query));
    expect(screen.getByText('done 7 previous newer next older')).toBeInTheDocument();
  });

  it('reads the page again after a live change and shows the counts of the server', async () => {
    await shown();
    vi.mocked(listRuns).mockResolvedValue(answer(6, []));

    act(() => receive('run', { rows: [], removed: [row.key], counts: runsPage([], { part: 'done' }).counts }));

    await waitFor(() => expect(screen.getByText(/done 6/)).toBeInTheDocument());
    expect(listRuns).toHaveBeenCalledWith(query);
    expect(screen.queryByText('Run nine')).not.toBeInTheDocument();
  });

  it('makes one more request, not two, for the changes that come during one request', async () => {
    await shown();
    const release: Array<() => void> = [];
    vi.mocked(listRuns).mockImplementation(() => new Promise((resolve) => release.push(() => resolve(answer(5)))));
    const change = { rows: [], removed: [], counts: runsPage([], { part: 'done' }).counts };

    act(() => receive('run', change));
    act(() => receive('run', change));
    act(() => receive('run', change));
    expect(listRuns).toHaveBeenCalledTimes(1);
    await act(async () => release[0]?.());
    await waitFor(() => expect(listRuns).toHaveBeenCalledTimes(2));
    await act(async () => release[1]?.());

    await act(async () => {});
    expect(listRuns).toHaveBeenCalledTimes(2);
  });

  it('does not read again for a live change of the plain active view', async () => {
    vi.mocked(listRuns).mockReset();
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary()], { part: 'active' }));
    render(<Probe />, { wrapper: LiveBridgeProvider });
    await screen.findByText('Run one');
    vi.mocked(listRuns).mockClear();

    act(() => receive('run', { rows: [], removed: [], counts: runsPage([], { part: 'active' }).counts }));
    await act(async () => {});

    expect(listRuns).not.toHaveBeenCalled();
  });
});

describe('useRuns on a text search that matches an epic through a subtask', () => {
  const epic = { ...runSummary(), key: 'epic-1', name: 'Checkout', kind: 'epic' as const };

  function SearchProbe() {
    const { runs } = useRuns();
    const { showList } = useLiveActions();
    useEffect(() => {
      showList('active', 'refund');
    }, [showList]);
    return (
      <div>
        {runs.map((run) => (
          <p key={run.key}>{run.name}</p>
        ))}
      </div>
    );
  }

  it('keeps the epic after a live change of another run, reading the page again', async () => {
    vi.mocked(listRuns).mockReset();
    vi.mocked(listRuns).mockResolvedValue(runsPage([epic], { part: 'active' }));
    render(<SearchProbe />, { wrapper: LiveBridgeProvider });
    await screen.findByText('Checkout');
    vi.mocked(listRuns).mockClear();

    const other = { ...runSummary(), key: 'run-2', name: 'Other', createdAt: '2026-11-02T10:00:00.000Z' };
    act(() =>
      receive('run', { rows: [other], removed: [], counts: runsPage([epic, other], { part: 'active' }).counts }),
    );

    await waitFor(() => expect(listRuns).toHaveBeenCalledWith({ part: 'active', q: 'refund' }));
    expect(screen.getByText('Checkout')).toBeInTheDocument();
    expect(screen.queryByText('Other')).not.toBeInTheDocument();
  });
});
