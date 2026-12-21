import { act, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { acknowledge, emitted, fakeSocket, receive } from '../../test/environment/fake-socket';
import { flowView, runSummary } from '../../test/fixtures/fixtures';
import { doneItem, overviewView } from '../../test/fixtures/overview-fixtures';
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
import { ACTIVE, wholeRuns } from './use-live-bridge.spec-helpers';
import { useActiveRuns } from './index';
import type { RunSummary } from '@contract/api';

vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

let watch: (key: string | null) => void = () => undefined;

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

describe('useLiveBridge watched reads', () => {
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

describe('the busy mark of the watches', () => {
  it('stays on for a watch from the moment it is asked, across a disconnect and reconnect, until its answer or its acknowledgement', () => {
    const busy = (): string | null => document.documentElement.getAttribute('aria-busy');
    const { unmount } = render(<Probe />, { wrapper: LiveBridgeProvider });
    // The run list is asked when the bridge attaches, before the socket connects.
    expect(busy()).toBe('true');
    act(() => watch('run-1'));
    expect(busy()).toBe('true');

    act(() => receive('connect'));
    act(() => receive('disconnect'));
    expect(busy()).toBe('true');
    act(() => receive('connect'));
    act(() => acknowledge('runs'));
    expect(busy()).toBe('true');

    act(() => receive('flow', { key: 'run-1', view: flowView({ name: 'Flow one' }) }));
    expect(busy()).toBeNull();

    act(() => watch('run-2'));
    expect(busy()).toBe('true');
    act(() => acknowledge('watch', { answered: false }));
    expect(busy()).toBeNull();

    act(() => watch(null));
    expect(busy()).toBeNull();

    act(() => watch('run-3'));
    expect(busy()).toBe('true');
    unmount();
    expect(busy()).toBeNull();
  });
});
