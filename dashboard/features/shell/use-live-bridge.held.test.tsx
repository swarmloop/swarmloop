import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { emitted, receive } from '../../test/environment/fake-socket';
import { runSummary } from '../../test/fixtures/fixtures';
import { runsPage } from '../../test/fixtures/runs-page';
import { LiveBridgeProvider, useLiveActions, useLiveBridge, useLiveWatch } from './use-live-bridge';
import { ACTIVE, wholeRuns } from './use-live-bridge.spec-helpers';
import { useActiveList, useActiveRuns } from './index';
import type { RunSummary } from '@contract/api';
import type { RunsQuery } from '@contract/views/run-list';

vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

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

  describe('the step message of the queries held', () => {
    const plan = { key: 'run-1', step: 'plan' };
    const review = { key: 'run-1', step: 'code-review' };

    function WatchStep({ query }: { query: { key: string; step: string } | null }) {
      useLiveWatch('step', query);
      return null;
    }

    it('sends the step queries of several hooks together, and again on every connect', () => {
      render(
        <>
          <WatchStep query={plan} />
          <WatchStep query={review} />
        </>,
        { wrapper: LiveBridgeProvider },
      );
      expect(emitted).toHaveBeenLastCalledWith('step', [plan, review]);

      emitted.mockClear();
      act(() => receive('connect'));

      expect(emitted).toHaveBeenCalledWith('step', [plan, review]);
    });

    it('sends the same query held twice once, and keeps it until the last holder goes', () => {
      const { rerender } = render(
        <>
          <WatchStep query={plan} />
          <WatchStep query={{ ...plan }} />
        </>,
        { wrapper: LiveBridgeProvider },
      );
      expect(emitted.mock.calls.filter(([name]) => name === 'step')).toEqual([['step', [plan]]]);

      emitted.mockClear();
      rerender(<WatchStep query={plan} />);
      expect(emitted).not.toHaveBeenCalled();

      rerender(<WatchStep query={null} />);
      expect(emitted).toHaveBeenCalledWith('step', []);
    });
  });
});
