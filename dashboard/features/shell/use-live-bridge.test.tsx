import { act, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { emitted, fakeSocket, receive } from '../../test/environment/fake-socket';
import { flowView, runSummary } from '../../test/fixtures/fixtures';
import { doneItem, overviewView } from '../../test/fixtures/overview-fixtures';
import { runsPage } from '../../test/fixtures/runs-page';
import { statsView } from '../../test/fixtures/stats-fixtures';
import {
  LiveBridgeProvider,
  useBacklogEvents,
  useBacklogLastMessage,
  useLiveActions,
  useLiveBridge,
  useLiveMessage,
  useLiveWatch,
} from './use-live-bridge';
import { useActiveList, useActiveRuns } from './index';
import type { RunSummary } from '@contract/api';
import type { RunsQuery } from '@contract/views/run-list';

vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

let watch: (key: string | null) => void = () => undefined;

const ACTIVE: RunsQuery = { part: 'active', q: '' };

/** The whole `runs` message of a query: its rows as a list part and the rest of its page as a view part. */
function wholeRuns(rows: RunSummary[], query: RunsQuery = ACTIVE, rest: object = {}) {
  const { runs, ...page } = runsPage(rows, { part: query.part });
  return { query, rows: { items: runs }, page: { view: { ...page, ...rest } } };
}

function Probe() {
  const { runs, loaded, flow, logs, connected, paused } = useLiveBridge((snapshot) => snapshot);
  const shopLast = useBacklogLastMessage('shop');
  const { watchRun } = useLiveActions();
  useEffect(() => {
    watch = watchRun;
  }, [watchRun]);
  return (
    <div>
      <p>{connected ? 'live' : 'offline'}</p>
      <p>{paused ? 'paused' : 'running'}</p>
      <p>shop last {shopLast ?? 'none'}</p>
      <p>{loaded ? 'loaded' : 'not loaded'}</p>
      {runs.map((run) => (
        <p key={run.key}>{run.name}</p>
      ))}
      {flow ? <p>flow {flow.name}</p> : null}
      {flow ? <p>status {flow.status}</p> : null}
      {logs.map((entry) => (
        <p key={`${entry.step}${entry.command ?? ''}`} data-testid={`log-${entry.step}`}>
          {entry.body.replaceAll('\n', ' ').trim()}
        </p>
      ))}
    </div>
  );
}

describe('useLiveBridge', () => {
  it('re-sends watch for the watched run on every connect', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });

    act(() => watch('r1'));
    expect(emitted).toHaveBeenNthCalledWith(1, 'watch', 'r1');

    act(() => receive('connect'));
    act(() => receive('connect'));

    expect(emitted.mock.calls.filter(([name]) => name === 'watch')).toEqual([
      ['watch', 'r1'],
      ['watch', 'r1'],
      ['watch', 'r1'],
    ]);
  });

  it('counts every connect in the snapshot', () => {
    function Connects() {
      return <p>connects {useLiveBridge((snapshot) => snapshot.connects)}</p>;
    }
    render(<Connects />, { wrapper: LiveBridgeProvider });
    expect(screen.getByText('connects 0')).toBeInTheDocument();

    act(() => {
      receive('connect');
      receive('disconnect');
      receive('connect');
    });

    expect(screen.getByText('connects 2')).toBeInTheDocument();
  });

  it('hands a command message to the listeners of `command`', () => {
    const heard: unknown[] = [];
    function Hears() {
      useLiveMessage('command', (message) => heard.push(message));
      return null;
    }
    render(<Hears />, { wrapper: LiveBridgeProvider });
    const message = { commandId: 'c1', part: { view: { commandId: 'c1' } } };

    act(() => receive('command', message));

    expect(heard).toEqual([message]);
  });

  it('sends only the plain active view on connect once no run is watched', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });
    act(() => watch('r1'));
    act(() => watch(null));
    emitted.mockClear();

    act(() => receive('connect'));

    expect(emitted.mock.calls).toEqual([['runs', [ACTIVE]]]);
  });

  it('keeps whether the server is paused from the parts of the server message: the whole view, then a changed part', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });
    expect(screen.getByText('running')).toBeInTheDocument();

    act(() => receive('server', { part: { view: { paused: true } } }));
    expect(screen.getByText('paused')).toBeInTheDocument();

    act(() => receive('server', { part: { changed: { paused: false }, removed: [] } }));
    expect(screen.getByText('running')).toBeInTheDocument();

    act(() => receive('server', { part: { changed: { paused: true }, removed: [] } }));
    expect(screen.getByText('paused')).toBeInTheDocument();
    act(() => receive('server', { part: { view: { paused: false } } }));
    expect(screen.getByText('running')).toBeInTheDocument();
  });

  it('replaces the runs with the whole message of the shown view', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });

    act(() => receive('runs', wholeRuns([runSummary()])));
    expect(screen.getByText('Run one')).toBeInTheDocument();

    act(() => receive('runs', wholeRuns([{ ...runSummary(), key: 'run-2', name: 'Run two' }])));
    expect(screen.getByText('Run two')).toBeInTheDocument();
    expect(screen.queryByText('Run one')).not.toBeInTheDocument();
  });

  it('is loaded after the first whole message of the shown view', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });
    expect(screen.getByText('not loaded')).toBeInTheDocument();
    act(() => receive('runs', wholeRuns([])));
    expect(screen.getByText('loaded')).toBeInTheDocument();
  });

  it('keeps the flow of the watched run and ignores another one', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });
    act(() => watch('run-1'));

    act(() => receive('flow', { key: 'run-2', view: flowView({ key: 'run-2', name: 'Other run' }) }));
    expect(screen.queryByText('flow Other run')).not.toBeInTheDocument();

    act(() => receive('flow', { key: 'run-1', view: flowView({ name: 'Flow one' }) }));
    expect(screen.getByText('flow Flow one')).toBeInTheDocument();
  });

  it('merges a flow part into the held flow, and a whole view replaces it', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });
    act(() => watch('run-1'));
    act(() => receive('flow', { key: 'run-1', changed: { name: 'No page yet' }, removed: [] }));
    expect(screen.queryByText('flow No page yet')).not.toBeInTheDocument();

    act(() => receive('flow', { key: 'run-1', view: flowView({ name: 'Flow one', status: 'running' }) }));
    act(() => receive('flow', { key: 'run-1', changed: { name: 'Flow two' }, removed: [] }));
    expect(screen.getByText('flow Flow two')).toBeInTheDocument();
    expect(screen.getByText('status running')).toBeInTheDocument();

    act(() => receive('flow', { key: 'run-1', view: flowView({ name: 'Flow three', status: 'done' }) }));
    expect(screen.getByText('flow Flow three')).toBeInTheDocument();
    expect(screen.getByText('status done')).toBeInTheDocument();
  });

  it('gives the page the whole view again when the watch is sent again after a reconnect', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });
    act(() => watch('run-1'));
    act(() => receive('flow', { key: 'run-1', view: flowView({ name: 'Flow one' }) }));
    act(() => receive('disconnect'));
    act(() => receive('connect'));
    expect(emitted.mock.calls.filter(([name]) => name === 'watch')).toEqual([
      ['watch', 'run-1'],
      ['watch', 'run-1'],
    ]);
    act(() => receive('flow', { key: 'run-1', view: flowView({ name: 'Flow after' }) }));
    expect(screen.getByText('flow Flow after')).toBeInTheDocument();
  });

  it('shows the log of the watched run as its parts append, and ignores another run', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });
    act(() => watch('run-1'));

    act(() => receive('log', { key: 'run-2', step: 'plan', at: 0, text: 'other\n' }));
    act(() => receive('log', { key: 'run-1', step: 'plan', at: 0, text: 'one\n' }));
    act(() => receive('log', { key: 'run-1', step: 'plan', at: 4, text: 'two\n' }));

    expect(screen.queryByText(/other/)).not.toBeInTheDocument();
    expect(screen.getByTestId('log-plan')).toHaveTextContent('one two');
  });

  it('shows a note in place of the log until the next part', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });
    act(() => watch('run-1'));
    act(() => receive('log', { key: 'run-1', step: 'checks', command: 0, at: 0, text: 'one\n' }));
    act(() => receive('log', { key: 'run-1', step: 'checks', command: 0, body: 'waiting for a slot\n' }));
    expect(screen.getByTestId('log-checks')).toHaveTextContent('waiting for a slot');
    act(() => receive('log', { key: 'run-1', step: 'checks', command: 0, at: 4, text: 'two\n' }));
    expect(screen.getByTestId('log-checks')).toHaveTextContent('one two');
  });

  it('removes its listeners on unmount', () => {
    const { unmount } = render(<Probe />, { wrapper: LiveBridgeProvider });
    expect(fakeSocket.listenerCount('runs')).toBe(1);

    unmount();

    for (const event of [
      'connect',
      'disconnect',
      'runs',
      'flow',
      'log',
      'backlog',
      'done',
      'overview',
      'step',
      'transcript',
      'readiness',
      'figures',
      'signIn',
      'remote',
    ]) {
      expect(fakeSocket.listenerCount(event)).toBe(0);
    }
  });

  it('a rows part replaces its rows in the held list and the list renders as after a whole message', () => {
    const row = (key: string, name: string, createdAt: string): RunSummary => ({
      ...runSummary(),
      key,
      name,
      title: name,
      createdAt,
    });
    const first = row('r-1', 'First', '2026-11-02T10:00:00.000Z');
    const second = row('r-2', 'Second', '2026-11-01T10:00:00.000Z');
    const renamed = { ...second, name: 'Second renamed', title: 'Second renamed' };
    const { unmount } = render(<Probe />, { wrapper: LiveBridgeProvider });
    act(() => receive('runs', wholeRuns([first, second])));

    act(() => receive('runs', { query: ACTIVE, rows: { changed: [renamed], removed: [], order: ['r-1', 'r-2'] } }));
    const afterPart = screen.getAllByText(/^(First|Second)/).map((node) => node.textContent);
    unmount();

    render(<Probe />, { wrapper: LiveBridgeProvider });
    act(() => receive('runs', wholeRuns([first, renamed])));
    const afterWhole = screen.getAllByText(/^(First|Second)/).map((node) => node.textContent);

    expect(afterPart).toEqual(['First', 'Second renamed']);
    expect(afterPart).toEqual(afterWhole);
  });

  it('removes a row a part names, and ignores a part while no whole message came', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });
    const second = { ...runSummary(), key: 'r-2', name: 'Run two' };
    act(() => receive('runs', { query: ACTIVE, rows: { changed: [second], removed: [], order: ['r-2'] } }));
    expect(screen.queryByText('Run two')).not.toBeInTheDocument();

    act(() => receive('runs', wholeRuns([runSummary(), second])));
    act(() => receive('runs', { query: ACTIVE, rows: { changed: [], removed: ['r-2'], order: ['run-1'] } }));

    expect(screen.queryByText('Run two')).not.toBeInTheDocument();
    expect(screen.getByText('Run one')).toBeInTheDocument();
  });

  it('hands an events message to the listeners of useLiveMessage', () => {
    const heard: unknown[] = [];
    function Hear() {
      useLiveMessage('events', (message) => heard.push(message));
      return null;
    }
    render(
      <>
        <Probe />
        <Hear />
      </>,
      { wrapper: LiveBridgeProvider },
    );
    act(() => watch('r1'));

    const entry = { key: 'r1', step: 'implement', part: { appended: [] } };
    act(() => receive('events', entry));
    expect(heard).toEqual([entry]);
  });

  it('keeps the time of the newest message a backlog event carries, and leaves it when an event has none', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });
    expect(screen.getByText('shop last none')).toBeInTheDocument();

    const message = { id: 1, author: 'planner', kind: 'message', text: 'Hi', proposes: null, offers: [] };
    act(() => receive('backlog', { backlog: 'shop', message: { ...message, createdAt: '2026-11-30T10:00:00Z' } }));
    expect(screen.getByText('shop last 2026-11-30T10:00:00Z')).toBeInTheDocument();

    act(() => receive('backlog', { backlog: 'shop' }));
    expect(screen.getByText('shop last 2026-11-30T10:00:00Z')).toBeInTheDocument();
  });

  it('hands each backlog event to a subscriber in the order it arrived, even when several come in one render', () => {
    const heard: string[] = [];
    function Subscriber() {
      useBacklogEvents((entry) => heard.push(`${entry.backlog}:${entry.items?.decisionCount ?? 'none'}`));
      return null;
    }
    render(<Subscriber />, { wrapper: LiveBridgeProvider });

    act(() => {
      receive('backlog', { backlog: 'shop', items: { decisionCount: 1 } });
      receive('backlog', { backlog: 'api' });
      receive('backlog', { backlog: 'shop', items: { decisionCount: 2 } });
    });

    expect(heard).toEqual(['shop:1', 'api:none', 'shop:2']);
  });

  it('stops handing events to a subscriber that unmounted, and moves nothing for a rows part of a labelled run', () => {
    const heard: string[] = [];
    function Subscriber() {
      useBacklogEvents((entry) => heard.push(entry.backlog));
      return null;
    }
    const { unmount } = render(
      <>
        <Probe />
        <Subscriber />
      </>,
      { wrapper: LiveBridgeProvider },
    );

    act(() => receive('runs', wholeRuns([{ ...runSummary(), backlog: { name: 'shop', milestone: 3 } }])));
    expect(heard).toEqual([]);

    unmount();
    act(() => receive('backlog', { backlog: 'shop' }));
    expect(heard).toEqual([]);
  });

  it('applies the spend of a run as a rows part to the held row, with no message of its own', () => {
    function Usage() {
      const runs = useLiveBridge((snapshot) => snapshot.runs);
      return (
        <div>
          {runs.map((run) => (
            <p key={run.key}>usd {run.usd}</p>
          ))}
        </div>
      );
    }
    render(<Usage />, { wrapper: LiveBridgeProvider });
    act(() => receive('runs', wholeRuns([{ ...runSummary(), usd: 1 }])));
    expect(screen.getByText('usd 1')).toBeInTheDocument();

    act(() =>
      receive('runs', {
        query: ACTIVE,
        rows: { changed: [{ ...runSummary(), usd: 2.5 }], removed: [], order: ['run-1'] },
      }),
    );

    expect(screen.getByText('usd 2.5')).toBeInTheDocument();
    expect(fakeSocket.listenerCount('usage')).toBe(0);
  });

  it('holds the items of a done event, null before the first one', () => {
    function Done() {
      const done = useLiveBridge((snapshot) => snapshot.done);
      return <p>{done === null ? 'no event' : done.map((item) => item.key).join(',')}</p>;
    }
    render(<Done />, { wrapper: LiveBridgeProvider });
    expect(screen.getByText('no event')).toBeInTheDocument();

    act(() => receive('done', { items: [doneItem(runSummary()), doneItem({ ...runSummary(), key: 'run-2' })] }));

    expect(screen.getByText('run-1,run-2')).toBeInTheDocument();
  });

  it('sends overview with the range and time zone at once, again on a change and on every connect', () => {
    let watchOverview: ReturnType<typeof useLiveActions>['watchOverview'] = () => undefined;
    function Watcher() {
      watchOverview = useLiveActions().watchOverview;
      return null;
    }
    render(<Watcher />, { wrapper: LiveBridgeProvider });

    act(() => watchOverview('week', -60));
    expect(emitted).toHaveBeenLastCalledWith('overview', { range: 'week', tz: -60 });

    act(() => watchOverview('day', -60));
    expect(emitted).toHaveBeenLastCalledWith('overview', { range: 'day', tz: -60 });

    emitted.mockClear();
    act(() => receive('connect'));
    expect(emitted).toHaveBeenCalledWith('overview', { range: 'day', tz: -60 });
  });

  it('tells the server that no overview is shown any more, and asks for none on the next connect', () => {
    let actions: ReturnType<typeof useLiveActions> | undefined;
    function Watcher() {
      actions = useLiveActions();
      return null;
    }
    render(<Watcher />, { wrapper: LiveBridgeProvider });
    act(() => actions?.watchOverview('week', -60));

    act(() => actions?.unwatchOverview());
    expect(emitted).toHaveBeenLastCalledWith('overview', null);

    emitted.mockClear();
    act(() => receive('connect'));
    expect(emitted).not.toHaveBeenCalledWith('overview', expect.anything());
  });

  it('asks for no overview on connect until a page has asked', () => {
    render(<Probe />, { wrapper: LiveBridgeProvider });
    act(() => receive('connect'));
    expect(emitted).not.toHaveBeenCalledWith('overview', expect.anything());
  });

  it('holds the view of an overview event, null before the first one', () => {
    function Overview() {
      const view = useLiveBridge((snapshot) => snapshot.overview);
      return <p>{view === null ? 'no event' : `range ${view.range}`}</p>;
    }
    render(<Overview />, { wrapper: LiveBridgeProvider });
    expect(screen.getByText('no event')).toBeInTheDocument();

    act(() => receive('overview', { range: 'day', part: { view: { ...overviewView(), range: 'day' } } }));

    expect(screen.getByText('range day')).toBeInTheDocument();
  });
});

describe('useLiveBridge parts', () => {
  it('applies a done part to the held items: the whole list first, then only the changed items, the gone keys and the order', () => {
    function Done() {
      const done = useLiveBridge((snapshot) => snapshot.done);
      return <p>{done === null ? 'no event' : done.map((item) => `${item.key}:${item.title}`).join(',')}</p>;
    }
    render(<Done />, { wrapper: LiveBridgeProvider });
    const first = doneItem(runSummary());
    const second = { ...doneItem({ ...runSummary(), key: 'run-2' }), title: 'Two' };
    act(() => receive('done', { changed: [second], removed: [], order: ['run-2'] }));
    expect(screen.getByText('no event')).toBeInTheDocument();

    act(() => receive('done', { items: [{ ...first, title: 'One' }, second] }));
    expect(screen.getByText('run-1:One,run-2:Two')).toBeInTheDocument();

    act(() =>
      receive('done', {
        changed: [{ ...second, title: 'Two again' }],
        removed: ['run-1'],
        order: ['run-2'],
      }),
    );
    expect(screen.getByText('run-2:Two again')).toBeInTheDocument();
  });

  it('applies an overview part to the held view: the whole view first, then only the changed keys', () => {
    function Overview() {
      const view = useLiveBridge((snapshot) => snapshot.overview);
      return <p>{view === null ? 'no event' : `${view.range} ${view.milestones.length}`}</p>;
    }
    render(<Overview />, { wrapper: LiveBridgeProvider });
    act(() => receive('overview', { range: 'week', part: { changed: { range: 'day' }, removed: [] } }));
    expect(screen.getByText('no event')).toBeInTheDocument();

    const whole = overviewView();
    act(() => receive('overview', { range: 'week', part: { view: { ...whole, range: 'week' } } }));
    expect(screen.getByText(`week ${whole.milestones.length}`)).toBeInTheDocument();

    act(() => receive('overview', { range: 'day', part: { changed: { range: 'day', milestones: [] }, removed: [] } }));
    expect(screen.getByText('day 0')).toBeInTheDocument();
  });

  it('applies a stats part to the held report: the whole view first, then only the changed keys', () => {
    function Stats() {
      const stats = useLiveBridge((snapshot) => snapshot.stats);
      return <p>{stats === null ? 'no event' : `to ${stats.to}`}</p>;
    }
    render(<Stats />, { wrapper: LiveBridgeProvider });
    expect(screen.getByText('no event')).toBeInTheDocument();

    act(() => receive('stats', { days: 7, part: { view: statsView({ to: '2026-11-10' }) } }));
    expect(screen.getByText('to 2026-11-10')).toBeInTheDocument();

    act(() => receive('stats', { days: 30, part: { changed: { to: '2026-11-11' }, removed: [] } }));
    expect(screen.getByText('to 2026-11-11')).toBeInTheDocument();
  });

  it('sends stats with the days and time zone at once and on every connect, and asks for none after unwatchStats', () => {
    let actions: ReturnType<typeof useLiveActions> | undefined;
    function Watcher() {
      actions = useLiveActions();
      return null;
    }
    render(<Watcher />, { wrapper: LiveBridgeProvider });
    act(() => receive('connect'));
    expect(emitted).not.toHaveBeenCalledWith('stats', expect.anything());

    act(() => actions?.watchStats(7, -60));
    expect(emitted).toHaveBeenLastCalledWith('stats', { days: 7, tz: -60 });

    emitted.mockClear();
    act(() => receive('connect'));
    expect(emitted).toHaveBeenCalledWith('stats', { days: 7, tz: -60 });

    act(() => actions?.unwatchStats());
    expect(emitted).toHaveBeenLastCalledWith('stats', null);
    emitted.mockClear();
    act(() => receive('connect'));
    expect(emitted).not.toHaveBeenCalledWith('stats', expect.anything());
  });

  it('keeps the active rows from the parts of the active view while the list shows another view', () => {
    function Active() {
      const keys = useActiveRuns().map((run) => run.key);
      return <p>active {keys.join(',') || 'none'}</p>;
    }
    function Shown() {
      const { showList } = useLiveActions();
      useEffect(() => showList('done', ''), [showList]);
      useLiveWatch('runs', { part: 'done', q: '' });
      return null;
    }
    render(
      <>
        <Shown />
        <Active />
      </>,
      { wrapper: LiveBridgeProvider },
    );

    act(() => receive('runs', wholeRuns([runSummary()])));
    expect(screen.getByText('active run-1')).toBeInTheDocument();

    const second = { ...runSummary(), key: 'run-2' };
    act(() => receive('runs', { query: ACTIVE, rows: { changed: [second], removed: ['run-1'], order: ['run-2'] } }));
    expect(screen.getByText('active run-2')).toBeInTheDocument();
  });
});

describe('useLiveBridge held query', () => {
  const filters = { backlog: 'shop', outcome: 'merged' as const };
  let actions: ReturnType<typeof useLiveActions>;

  /** The shown view and its rows, and the page holding the watch of the view as use-runs does. */
  function QueryProbe() {
    const view = useLiveBridge((snapshot) => snapshot.view);
    const { runs, previous, next, listing, counts } = useLiveBridge((snapshot) => snapshot);
    actions = useLiveActions();
    useLiveWatch('runs', view);
    return (
      <div>
        <p>view {JSON.stringify(view)}</p>
        <p>done count {counts.done}</p>
        <p>
          {listing ? 'listing' : 'listed'} previous {previous ?? 'none'} next {next ?? 'none'}
        </p>
        {runs.map((run) => (
          <p key={run.key}>{run.name}</p>
        ))}
      </div>
    );
  }
  const finishedRun = { ...runSummary(), state: 'done' as const, outcome: 'merged' as const };
  const page = (rows: RunSummary[]) => ({ ...runsPage(rows, { part: 'done' }), previous: 'newer', next: 'older' });
  const read = (query: RunsQuery) => actions.readMark(query);

  it('holds the filters and the cursor, and stores both cursors of the answer', () => {
    render(<QueryProbe />, { wrapper: LiveBridgeProvider });
    const query: RunsQuery = { part: 'done', q: 'one', cursor: 'c1', ...filters };
    act(() => actions.showList('done', 'one', filters, 'c1'));
    expect(screen.getByText(/^listing/)).toBeInTheDocument();

    act(() => actions.setPage(page([finishedRun]), query, read(query)));

    expect(screen.getByText(`view ${JSON.stringify(query)}`)).toBeInTheDocument();
    expect(screen.getByText('listed previous newer next older')).toBeInTheDocument();
    expect(screen.getByText('Run one')).toBeInTheDocument();
  });

  it('drops an answer for another filter or cursor, and an identical showList changes nothing', () => {
    render(<QueryProbe />, { wrapper: LiveBridgeProvider });
    act(() => actions.showList('done', '', filters));

    act(() => actions.setPage(page([finishedRun]), { part: 'done', q: '', backlog: 'blog', outcome: 'merged' }, 0));
    act(() => actions.setPage(page([finishedRun]), { part: 'done', q: '', cursor: 'c1', ...filters }, 0));
    expect(screen.queryByText('Run one')).not.toBeInTheDocument();

    act(() => actions.setPage(page([finishedRun]), { part: 'done', q: '', ...filters }, 0));
    act(() => actions.showList('done', '', { ...filters }));
    expect(screen.getByText('Run one')).toBeInTheDocument();
  });

  it('takes the parts of the shown view for the list and the parts of the active view for the active list only', () => {
    render(<QueryProbe />, { wrapper: LiveBridgeProvider });
    act(() => receive('runs', wholeRuns([runSummary()])));
    expect(screen.getByText('Run one')).toBeInTheDocument();

    act(() => actions.showList('active', '', { backlog: 'shop' }));
    expect(screen.getByText(/^listing/)).toBeInTheDocument();
    act(() => receive('runs', wholeRuns([{ ...runSummary(), name: 'Active again' }])));

    expect(screen.queryByText('Active again')).not.toBeInTheDocument();
    act(() =>
      receive('runs', wholeRuns([{ ...runSummary(), name: 'Shop run' }], { part: 'active', q: '', backlog: 'shop' })),
    );
    expect(screen.getByText('Shop run')).toBeInTheDocument();
  });

  it('keeps the counts of each view from the page part of its own query', () => {
    const everything = { ...page([finishedRun]).counts, done: 463 };
    render(<QueryProbe />, { wrapper: LiveBridgeProvider });
    act(() => actions.showList('done', '', { backlog: 'shop' }));
    const shown: RunsQuery = { part: 'done', q: '', backlog: 'shop' };
    act(() => receive('runs', wholeRuns([finishedRun], shown, { counts: { ...everything, done: 3 } })));

    act(() => receive('runs', wholeRuns([runSummary()], ACTIVE, { counts: everything })));

    expect(screen.getByText('done count 3')).toBeInTheDocument();
    act(() =>
      receive('runs', { query: shown, page: { changed: { counts: { ...everything, done: 4 } }, removed: [] } }),
    );
    expect(screen.getByText('done count 4')).toBeInTheDocument();
  });

  it('drops a page read when a socket part reached its view after the read started', () => {
    render(<QueryProbe />, { wrapper: LiveBridgeProvider });
    act(() => actions.showList('done', ''));
    const query: RunsQuery = { part: 'done', q: '' };
    const mark = read(query);

    act(() => receive('runs', wholeRuns([{ ...finishedRun, name: 'Newer' }], query)));
    act(() => actions.setPage(page([finishedRun]), query, mark));

    expect(screen.getByText('Newer')).toBeInTheDocument();
    expect(screen.queryByText('Run one')).not.toBeInTheDocument();
  });

  it('forgets the rows of a view that is not watched any more', () => {
    function Page({ shown }: { shown: boolean }) {
      useLiveWatch('runs', shown ? { part: 'done', q: '' } : null);
      const runs = useLiveBridge((snapshot) => snapshot.runs);
      actions = useLiveActions();
      return <p>rows {runs.length}</p>;
    }
    const { rerender } = render(<Page shown />, { wrapper: LiveBridgeProvider });
    act(() => actions.showList('done', ''));
    act(() => receive('runs', wholeRuns([finishedRun], { part: 'done', q: '' })));
    expect(screen.getByText('rows 1')).toBeInTheDocument();

    rerender(<Page shown={false} />);
    act(() => actions.showList('active', ''));
    act(() => actions.showList('done', ''));

    expect(screen.getByText('rows 0')).toBeInTheDocument();
  });

  describe('the active list', () => {
    function ActiveProbe() {
      const { runs, counts, loaded } = useActiveList();
      actions = useLiveActions();
      return (
        <p>
          {loaded ? 'loaded' : 'waiting'} active {counts.active} done {counts.done} rows{' '}
          {runs.map((run) => run.key).join(',')}
        </p>
      );
    }

    it('takes the parts of the active view with their unfiltered counts while a filtered view is held', () => {
      const everything = { ...page([finishedRun]).counts, active: 5, done: 463 };
      render(
        <>
          <QueryProbe />
          <ActiveProbe />
        </>,
        { wrapper: LiveBridgeProvider },
      );
      act(() => actions.showList('done', '', { backlog: 'shop' }));
      const shown: RunsQuery = { part: 'done', q: '', backlog: 'shop' };
      act(() => receive('runs', wholeRuns([finishedRun], shown, { counts: { ...everything, done: 3 } })));
      expect(screen.getByText(/^waiting active 0/)).toBeInTheDocument();

      act(() => receive('runs', wholeRuns([runSummary()], ACTIVE, { counts: everything })));
      expect(screen.getByText('loaded active 5 done 463 rows run-1')).toBeInTheDocument();

      act(() =>
        receive('runs', {
          query: ACTIVE,
          rows: { changed: [], removed: ['run-1'], order: [] },
          page: { changed: { counts: { ...everything, active: 4 } }, removed: [] },
        }),
      );
      expect(screen.getByText('loaded active 4 done 463 rows')).toBeInTheDocument();
      expect(screen.getByText('done count 3')).toBeInTheDocument();
    });

    it('takes an API page of the plain active view while another view is held, and leaves the held view alone', () => {
      render(
        <>
          <QueryProbe />
          <ActiveProbe />
        </>,
        { wrapper: LiveBridgeProvider },
      );
      act(() => actions.showList('done', ''));

      act(() => actions.setPage(runsPage([runSummary()], { part: 'active' }), ACTIVE, 0));

      expect(screen.getByText(/^loaded active 1 /)).toBeInTheDocument();
      expect(screen.getByText(/^listing/)).toBeInTheDocument();
      expect(screen.queryByText('Run one')).not.toBeInTheDocument();
    });

    it('shows the subtask rows of an epic from its own parent view, in the active list too', () => {
      const epic = { ...runSummary(), key: 'epic-1', name: 'Epic' };
      const task = { ...runSummary(), key: 'task-1', name: 'Task', parentKey: 'epic-1' };
      const parent: RunsQuery = { part: 'all', q: '', parent: 'epic-1' };
      render(
        <>
          <ActiveProbe />
          <Watch view={parent} />
        </>,
        { wrapper: LiveBridgeProvider },
      );
      act(() => receive('runs', wholeRuns([epic])));
      expect(screen.getByText('loaded active 1 done 0 rows epic-1')).toBeInTheDocument();

      act(() => receive('runs', wholeRuns([task], parent)));
      expect(screen.getByText('loaded active 1 done 0 rows epic-1,task-1')).toBeInTheDocument();

      act(() =>
        receive('runs', {
          query: parent,
          rows: { changed: [{ ...task, name: 'Task two' }], removed: [], order: ['task-1'] },
        }),
      );
      expect(screen.getByText('loaded active 1 done 0 rows epic-1,task-1')).toBeInTheDocument();
    });
  });

  function Watch({ view }: { view: RunsQuery | null }) {
    useLiveWatch('runs', view);
    return null;
  }

  describe('the runs message of the queries held', () => {
    const done: RunsQuery = { part: 'done', q: '' };
    const epic: RunsQuery = { part: 'all', q: '', parent: 'epic-1' };

    it('sends the union of the held queries in one message, the plain active view with the views of the pages', () => {
      render(
        <>
          <Watch view={done} />
          <Watch view={epic} />
        </>,
        { wrapper: LiveBridgeProvider },
      );

      expect(emitted.mock.calls).toEqual([
        ['runs', [ACTIVE, done]],
        ['runs', [ACTIVE, done, epic]],
      ]);
    });

    it('sends nothing for a second page that holds the same query, and keeps the query until the last of them goes', () => {
      const { rerender } = render(
        <>
          <Watch view={done} />
          <Watch view={{ ...done }} />
        </>,
        { wrapper: LiveBridgeProvider },
      );
      expect(emitted.mock.calls).toEqual([['runs', [ACTIVE, done]]]);

      emitted.mockClear();
      rerender(<Watch view={done} />);
      expect(emitted).not.toHaveBeenCalled();

      rerender(<Watch view={null} />);
      expect(emitted.mock.calls).toEqual([['runs', [ACTIVE]]]);
    });

    it('releases one query and keeps the other', () => {
      const { rerender } = render(
        <>
          <Watch view={done} />
          <Watch view={epic} />
        </>,
        { wrapper: LiveBridgeProvider },
      );
      emitted.mockClear();

      rerender(<Watch view={done} />);

      expect(emitted.mock.calls).toEqual([['runs', [ACTIVE, done]]]);
    });

    it('sends the union again on every connect', () => {
      render(
        <>
          <Watch view={done} />
          <Watch view={epic} />
        </>,
        { wrapper: LiveBridgeProvider },
      );
      emitted.mockClear();

      act(() => receive('connect'));

      expect(emitted.mock.calls).toEqual([['runs', [ACTIVE, done, epic]]]);
    });

    it('names a query by its words, whichever way its filters are ordered', () => {
      render(
        <>
          <Watch view={{ part: 'done', q: '', backlog: 'shop', outcome: 'merged' }} />
          <Watch view={{ outcome: 'merged', backlog: 'shop', q: '', part: 'done' }} />
        </>,
        { wrapper: LiveBridgeProvider },
      );

      expect(emitted).toHaveBeenCalledTimes(1);
    });

    it('gives each query its own rows: the parts of two queries reach their own state', () => {
      function Both() {
        const active = useActiveRuns().map((run) => run.key);
        const runs = useLiveBridge((snapshot) => snapshot.runs).map((run) => run.key);
        actions = useLiveActions();
        useLiveWatch('runs', done);
        return (
          <p>
            active {active.join(',') || 'none'} shown {runs.join(',') || 'none'}
          </p>
        );
      }
      render(<Both />, { wrapper: LiveBridgeProvider });
      act(() => actions.showList('done', ''));

      act(() => receive('runs', wholeRuns([runSummary()])));
      act(() => receive('runs', wholeRuns([{ ...finishedRun, key: 'done-1' }], done)));

      expect(screen.getByText('active run-1 shown done-1')).toBeInTheDocument();
    });
  });

  describe('watched reads', () => {
    function Watch({ query }: { query: { tz: number } | null }) {
      useLiveWatch('figures', query);
      return null;
    }

    function Hear({ heard }: { heard: unknown[] }) {
      useLiveMessage('figures', (message) => heard.push(message));
      return null;
    }

    it('sends its query, sends it again on every connect, and stops on a null query', () => {
      const { rerender } = render(<Watch query={{ tz: -60 }} />, { wrapper: LiveBridgeProvider });
      expect(emitted).toHaveBeenLastCalledWith('figures', { tz: -60 });

      emitted.mockClear();
      act(() => receive('connect'));
      expect(emitted).toHaveBeenCalledWith('figures', { tz: -60 });

      rerender(<Watch query={{ tz: 0 }} />);
      expect(emitted).toHaveBeenLastCalledWith('figures', { tz: 0 });

      emitted.mockClear();
      rerender(<Watch query={null} />);
      expect(emitted).toHaveBeenCalledWith('figures', null);
      emitted.mockClear();
      act(() => receive('connect'));
      expect(emitted).not.toHaveBeenCalledWith('figures', expect.anything());
    });

    it('keeps one watch for two pages with the same query until the last of them goes', () => {
      const { unmount } = render(
        <>
          <Watch query={{ tz: 5 }} />
          <Watch query={{ tz: 5 }} />
        </>,
        { wrapper: LiveBridgeProvider },
      );
      expect(emitted).toHaveBeenCalledTimes(1);
      expect(emitted).toHaveBeenCalledWith('figures', { tz: 5 });
      unmount();
      expect(emitted).toHaveBeenLastCalledWith('figures', null);
    });

    it('keeps the watch of a page that stays when another page with the same query goes', () => {
      const { rerender } = render(
        <>
          <Watch query={{ tz: 5 }} />
          <Watch query={{ tz: 5 }} />
        </>,
        { wrapper: LiveBridgeProvider },
      );
      emitted.mockClear();
      rerender(<Watch query={{ tz: 5 }} />);
      expect(emitted).not.toHaveBeenCalled();
      act(() => receive('connect'));
      expect(emitted).toHaveBeenCalledWith('figures', { tz: 5 });
    });

    it('sends nothing again for an equal query of a new render', () => {
      const { rerender } = render(<Watch query={{ tz: 5 }} />, { wrapper: LiveBridgeProvider });
      emitted.mockClear();
      rerender(<Watch query={{ tz: 5 }} />);
      expect(emitted).not.toHaveBeenCalled();
    });

    it('stops its watch on unmount', () => {
      const { unmount } = render(<Watch query={{ tz: 1 }} />, { wrapper: LiveBridgeProvider });
      emitted.mockClear();
      unmount();
      expect(emitted).toHaveBeenCalledWith('figures', null);
    });

    it('sends a null query nothing when nothing was watched', () => {
      render(<Watch query={null} />, { wrapper: LiveBridgeProvider });
      expect(emitted).not.toHaveBeenCalledWith('figures', null);
    });

    it('hands a message to the listeners of its name only', () => {
      const heard: unknown[] = [];
      render(<Hear heard={heard} />, { wrapper: LiveBridgeProvider });
      act(() => receive('figures', { tz: 0, part: { view: {} } }));
      act(() => receive('readiness', { part: { view: {} } }));
      expect(heard).toEqual([{ tz: 0, part: { view: {} } }]);
    });
  });
});
