import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listRuns, removeRun } from '../../lib/endpoints/endpoints';
import { receive } from '../../test/environment/fake-socket';
import { runSummary } from '../../test/fixtures/fixtures';
import { runsPage } from '../../test/fixtures/runs-page';
import { LiveBridgeProvider, useLiveActions } from '../shell';
import type { RunSummary } from '@contract/api';
import type { RunsQuery } from '@contract/views/run-list';
import { etaText } from '../../lib/format/eta-words';
import { useRuns } from './use-runs';

vi.mock('../../lib/endpoints/endpoints', () => ({ listRuns: vi.fn(), removeRun: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

/** The whole `runs` message of a query: its rows as a list part and the rest of its page as a view part. */
function wholeRuns(rows: RunSummary[], query: RunsQuery = { part: 'active', q: '' }) {
  const { runs, ...page } = runsPage(rows, { part: query.part });
  return { query, rows: { items: runs }, page: { view: page } };
}

function Probe({ onRemoved = () => undefined }: { onRemoved?: () => void }) {
  const { runs, error, connected, removeRun, removeNotice, removeError } = useRuns();
  return (
    <div>
      <p>{connected ? 'live' : 'offline'}</p>
      {error ? <p>{error}</p> : null}
      {removeNotice ? <p>{removeNotice}</p> : null}
      {removeError ? <p role="alert">{removeError}</p> : null}
      {runs.map((run) => (
        <div key={run.key}>
          <p>{run.name}</p>
          <button type="button" onClick={() => void removeRun(run.key, onRemoved)}>
            Remove {run.name}
          </button>
        </div>
      ))}
    </div>
  );
}

/** The answer of a remove that ended before the wait: the row's key with its receipt. */
const removed = { key: 'run-1', commandId: 'c-1', revision: 1, state: 'working' } as const;

describe('useRuns', () => {
  it('shows the runs from GET /runs on mount', async () => {
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary()], { part: 'active' }));

    render(<Probe />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText('Run one')).toBeInTheDocument();
    expect(listRuns).toHaveBeenCalledWith({ part: 'active', q: '' });
  });

  it('replaces the list with the whole message of its view', async () => {
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary()], { part: 'active' }));
    render(<Probe />, { wrapper: LiveBridgeProvider });
    await screen.findByText('Run one');

    act(() => receive('runs', wholeRuns([{ ...runSummary(), key: 'run-2', name: 'Run two' }])));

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
    vi.mocked(removeRun).mockResolvedValue(removed);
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
        finish = () => resolve(removed);
      }),
    );
    render(<Probe />, { wrapper: LiveBridgeProvider });
    await user.click(await screen.findByRole('button', { name: 'Remove Run one' }));

    act(() => receive('runs', wholeRuns([runSummary(), { ...runSummary(), key: 'run-2', name: 'Run two' }])));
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
    act(() => receive('runs', wholeRuns([{ ...runSummary(), status: 'running' }])));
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
    await act(async () => {});
    act(() => receive('connect'));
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

  it('reads nothing on the first connect', async () => {
    vi.mocked(listRuns).mockReset();
    vi.mocked(listRuns).mockResolvedValue(runsPage([], { part: 'done' }));
    render(<ShownProbe />, { wrapper: LiveBridgeProvider });
    await waitFor(() => expect(listRuns).toHaveBeenCalledWith({ part: 'done', q: 'nine' }));
    await act(async () => {});
    vi.mocked(listRuns).mockClear();

    act(() => receive('connect'));
    await act(async () => {});

    expect(listRuns).not.toHaveBeenCalled();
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
  let showListOf: ReturnType<typeof useLiveActions>['showList'] = () => undefined;

  function QueryProbe() {
    const { runs, counts, previous, next } = useRuns();
    const { showList } = useLiveActions();
    showListOf = showList;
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
    act(() => receive('connect'));

    await waitFor(() => expect(listRuns).toHaveBeenCalledWith(query));
    expect(screen.getByText('done 7 previous newer next older')).toBeInTheDocument();
  });

  it('follows the parts of its view with no read: the counts, the cursors and the rows of the server', async () => {
    await shown();

    act(() =>
      receive('runs', {
        query,
        rows: { changed: [], removed: [row.key], order: [] },
        page: {
          changed: { counts: { ...runsPage([], { part: 'done' }).counts, done: 6 }, next: 'later' },
          removed: [],
        },
      }),
    );

    expect(screen.getByText('done 6 previous newer next later')).toBeInTheDocument();
    expect(screen.queryByText('Run nine')).not.toBeInTheDocument();
    expect(listRuns).not.toHaveBeenCalled();
  });

  it('reads the new view once when a person changes it, and never the plain active view', async () => {
    await shown();
    vi.mocked(listRuns).mockResolvedValue(answer(7, []));

    act(() => {
      showListOf('done', 'nine');
    });

    await waitFor(() => expect(listRuns).toHaveBeenCalledTimes(1));
    expect(listRuns).toHaveBeenCalledWith({ part: 'done', q: 'nine' });
  });

  it('does not read again for a change of the plain active view', async () => {
    vi.mocked(listRuns).mockReset();
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary()], { part: 'active' }));
    render(<Probe />, { wrapper: LiveBridgeProvider });
    await screen.findByText('Run one');
    vi.mocked(listRuns).mockClear();

    act(() => receive('runs', { query: { part: 'active', q: '' }, rows: { changed: [], removed: [], order: [] } }));
    await act(async () => {});

    expect(listRuns).not.toHaveBeenCalled();
  });

  it('drops a read that a socket part overtook', async () => {
    vi.mocked(listRuns).mockReset();
    let release: (() => void) | undefined;
    vi.mocked(listRuns).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(runsPage([{ ...runSummary(), name: 'Old read' }], { part: 'active' }));
        }),
    );
    render(<Probe />, { wrapper: LiveBridgeProvider });

    act(() => receive('runs', wholeRuns([{ ...runSummary(), name: 'From the socket' }])));
    await act(async () => release?.());

    expect(screen.getByText('From the socket')).toBeInTheDocument();
    expect(screen.queryByText('Old read')).not.toBeInTheDocument();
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

  it('keeps the epic and follows the parts of the searched view, with no read', async () => {
    vi.mocked(listRuns).mockReset();
    vi.mocked(listRuns).mockResolvedValue(runsPage([epic], { part: 'active' }));
    render(<SearchProbe />, { wrapper: LiveBridgeProvider });
    await screen.findByText('Checkout');
    vi.mocked(listRuns).mockClear();

    act(() =>
      receive('runs', {
        query: { part: 'active', q: 'refund' },
        rows: { changed: [{ ...epic, name: 'Checkout renamed' }], removed: [], order: ['epic-1'] },
      }),
    );

    expect(screen.getByText('Checkout renamed')).toBeInTheDocument();
    expect(listRuns).not.toHaveBeenCalled();
  });

  it('keeps a taken remove in the list, with a notice, until its end', async () => {
    const user = userEvent.setup({ delay: null });
    const onRemoved = vi.fn();
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary()], { part: 'active' }));
    vi.mocked(removeRun).mockResolvedValue({ taken: true, key: 'run-1', commandId: 'c-1', revision: 1, state: 'working' });
    render(<Probe onRemoved={onRemoved} />, { wrapper: LiveBridgeProvider });
    await user.click(await screen.findByRole('button', { name: 'Remove Run one' }));

    expect(await screen.findByText('Removing run-1 is at work; the list keeps it until the removal ends.')).toBeInTheDocument();
    expect(screen.getByText('Run one')).toBeInTheDocument();
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it('drops a taken remove and leaves its page when its command ends well', async () => {
    const user = userEvent.setup({ delay: null });
    const onRemoved = vi.fn();
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary()], { part: 'active' }));
    vi.mocked(removeRun).mockResolvedValue({ taken: true, key: 'run-1', commandId: 'c-1', revision: 1, state: 'working' });
    render(<Probe onRemoved={onRemoved} />, { wrapper: LiveBridgeProvider });
    await user.click(await screen.findByRole('button', { name: 'Remove Run one' }));
    await screen.findByText(/is at work/);

    act(() => receive('command', { commandId: 'c-1', part: { view: { commandId: 'c-1', type: 'remove', state: 'succeeded', value: null, error: null } } }));

    await waitFor(() => expect(screen.queryByText('Run one')).not.toBeInTheDocument());
    expect(onRemoved).toHaveBeenCalledTimes(1);
  });

  it('ends each of two taken removes on its own end, and keeps the notice while either is at work', async () => {
    const user = userEvent.setup({ delay: null });
    const onRemoved = vi.fn();
    const second = { ...runSummary(), key: 'run-2', name: 'Run two' };
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary(), second], { part: 'active' }));
    vi.mocked(removeRun)
      .mockResolvedValueOnce({ taken: true, key: 'run-1', commandId: 'c-1', revision: 1, state: 'working' })
      .mockResolvedValueOnce({ taken: true, key: 'run-2', commandId: 'c-2', revision: 1, state: 'working' });
    render(<Probe onRemoved={onRemoved} />, { wrapper: LiveBridgeProvider });
    await user.click(await screen.findByRole('button', { name: 'Remove Run one' }));
    await user.click(await screen.findByRole('button', { name: 'Remove Run two' }));
    await screen.findByText(/Removing run-2 is at work/);

    act(() => receive('command', { commandId: 'c-2', part: { view: { commandId: 'c-2', type: 'remove', state: 'succeeded', value: null, error: null } } }));

    await waitFor(() => expect(screen.queryByText('Run two')).not.toBeInTheDocument());
    expect(screen.getByText(/Removing run-1 is at work/)).toBeInTheDocument();
    expect(screen.queryByText(/Removing run-2/)).not.toBeInTheDocument();

    act(() => receive('command', { commandId: 'c-1', part: { view: { commandId: 'c-1', type: 'remove', state: 'succeeded', value: null, error: null } } }));

    await waitFor(() => expect(screen.queryByText(/is at work/)).not.toBeInTheDocument());
    expect(onRemoved).toHaveBeenCalledTimes(2);
  });

  it('keeps a taken remove in the list and shows its error when the removal fails', async () => {
    const user = userEvent.setup({ delay: null });
    const onRemoved = vi.fn();
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary()], { part: 'active' }));
    vi.mocked(removeRun).mockResolvedValue({ taken: true, key: 'run-1', commandId: 'c-1', revision: 1, state: 'working' });
    render(<Probe onRemoved={onRemoved} />, { wrapper: LiveBridgeProvider });
    await user.click(await screen.findByRole('button', { name: 'Remove Run one' }));
    await screen.findByText(/is at work/);

    act(() => receive('command', { commandId: 'c-1', part: { view: { commandId: 'c-1', type: 'remove', state: 'failed', value: null, error: { message: 'a folder is busy' } } } }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Removing run-1 failed: a folder is busy');
    expect(screen.getByText('Run one')).toBeInTheDocument();
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it('clears the error of an earlier taken remove when a new remove is sent', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(listRuns).mockResolvedValue(runsPage([runSummary()], { part: 'active' }));
    vi.mocked(removeRun)
      .mockResolvedValueOnce({ taken: true, key: 'run-1', commandId: 'c-1', revision: 1, state: 'working' })
      .mockReturnValueOnce(new Promise(() => undefined));
    render(<Probe onRemoved={vi.fn()} />, { wrapper: LiveBridgeProvider });
    await user.click(await screen.findByRole('button', { name: 'Remove Run one' }));
    await screen.findByText(/is at work/);
    act(() => receive('command', { commandId: 'c-1', part: { view: { commandId: 'c-1', type: 'remove', state: 'failed', value: null, error: { message: 'a folder is busy' } } } }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Removing run-1 failed: a folder is busy');

    await user.click(screen.getByRole('button', { name: 'Remove Run one' }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
