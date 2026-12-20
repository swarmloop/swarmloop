import { describe, expect, it } from 'vitest';
import type { RunSummary } from '@contract/api';
import type { RunsPage, RunsQuery } from '@contract/views/run-list';
import { runSummary } from '../../../test/fixtures/fixtures';
import { runsPage } from '../../../test/fixtures/runs-page';
import { runsQueryKey } from './held-watches';
import { ACTIVE_VIEW, RunRowsLive } from './run-rows-live';

const NO_COUNTS = { active: 0, 'needs-you': 0, working: 0, done: 0, planned: 0, all: 0 };

type State = Parameters<RunRowsLive['onParts']>[0];

function stateOf(view: RunsQuery = ACTIVE_VIEW): State {
  return {
    runs: [],
    activeRuns: [],
    activeCounts: NO_COUNTS,
    activeLoaded: false,
    loaded: false,
    counts: NO_COUNTS,
    view,
    next: null,
    previous: null,
    otherMatches: 0,
    listing: false,
  };
}

const run = (key: string, extra: Partial<RunSummary> = {}): RunSummary => ({
  ...runSummary(),
  key,
  name: key,
  backlog: { name: 'shop', milestone: null, task: key },
  ...extra,
});

/** The whole message of a query: its page as the server answers it, split into rows and the rest. */
function whole(rows: RunSummary[], query: RunsQuery) {
  const { runs, ...rest } = runsPage(rows, { part: query.part, q: query.q, backlog: query.backlog });
  return { rows: { items: runs }, page: { view: rest } };
}

/** A store of the rows holding the given queries, with the state a snapshot would carry. */
function setup(held: RunsQuery[], view: RunsQuery = ACTIVE_VIEW) {
  const keys = new Set([ACTIVE_VIEW, ...held].map(runsQueryKey));
  const rows = new RunRowsLive((query) => keys.has(runsQueryKey(query)));
  let state = stateOf(view);
  const apply = (patch: Partial<State>): State => (state = { ...state, ...patch });
  return { rows, apply, get: () => state };
}

describe('RunRowsLive', () => {
  it("takes the left list's active rows and counts only from the parts of the plain active view", () => {
    const filtered: RunsQuery = { part: 'done', q: '', backlog: 'shop' };
    const { rows, apply, get } = setup([filtered], filtered);
    apply(rows.onParts(get(), filtered, whole([run('done-1', { state: 'done' })], filtered)));
    expect(get().activeLoaded).toBe(false);
    expect(get().activeRuns).toEqual([]);

    apply(rows.onParts(get(), ACTIVE_VIEW, whole([run('a-1'), run('a-2')], ACTIVE_VIEW)));

    expect(get().activeLoaded).toBe(true);
    expect(get().activeRuns.map((row) => row.key)).toEqual(['a-1', 'a-2']);
    expect(get().activeCounts.active).toBe(2);
  });

  it('holds every active run of every backlog with its backlog while a filtered Runs page view is held, and makes no read', () => {
    const view: RunsQuery = { part: 'done', q: 'd-', cursor: 'c1', backlog: 'shop' };
    const { rows, apply, get } = setup([view], view);
    const other = run('b-1', { backlog: { name: 'blog', milestone: 2, task: 'b' } });
    apply(rows.show(view));
    apply(rows.onParts(get(), view, whole([run('d-1', { state: 'done' })], view)));

    apply(rows.onParts(get(), ACTIVE_VIEW, whole([run('a-1'), other], ACTIVE_VIEW)));

    expect(get().activeRuns.map((row) => [row.key, row.backlog?.name])).toEqual([
      ['a-1', 'shop'],
      ['b-1', 'blog'],
    ]);
    expect(get().runs.map((row) => row.key)).toEqual(['d-1']);
    expect(get().view).toEqual(view);
  });

  it('changes the shown view and leaves the active list as it was when a view change is made', () => {
    const view: RunsQuery = { part: 'done', q: '' };
    const { rows, apply, get } = setup([view]);
    apply(rows.onParts(get(), ACTIVE_VIEW, whole([run('a-1')], ACTIVE_VIEW)));

    apply(rows.show(view));

    expect(get().view).toEqual(view);
    expect(get().listing).toBe(true);
    expect(get().runs).toEqual([]);
    expect(get().activeRuns.map((row) => row.key)).toEqual(['a-1']);
  });

  it('applies the rows part by key and the page part as a view part, after the whole message', () => {
    const { rows, apply, get } = setup([]);
    apply(rows.onParts(get(), ACTIVE_VIEW, whole([run('a-1'), run('a-2')], ACTIVE_VIEW)));

    apply(
      rows.onParts(get(), ACTIVE_VIEW, {
        rows: { changed: [run('a-2', { name: 'renamed' }), run('a-3')], removed: ['a-1'], order: ['a-3', 'a-2'] },
        page: { changed: { counts: { ...NO_COUNTS, active: 2 } }, removed: [] },
      }),
    );

    expect(get().activeRuns.map((row) => row.name)).toEqual(['a-3', 'renamed']);
    expect(get().activeCounts.active).toBe(2);
  });

  it('ignores a part for a view nobody watches, and forgets a view that is released', () => {
    const view: RunsQuery = { part: 'done', q: '' };
    const { rows, apply, get } = setup([view], view);
    apply(rows.onParts(get(), { part: 'planned', q: '' }, whole([run('p-1')], { part: 'planned', q: '' })));
    expect(get().loaded).toBe(false);

    apply(rows.onParts(get(), view, whole([run('d-1', { state: 'done' })], view)));
    expect(get().loaded).toBe(true);
    rows.forget(view);

    expect(rows.show(view)).toMatchObject({ listing: true, runs: [] });
  });

  it('drops a page read when a socket message reached its view since the read started, and takes it otherwise', () => {
    const { rows, apply, get } = setup([]);
    const page: RunsPage = runsPage([run('read-1')], { part: 'active' });
    const mark = rows.stamp(ACTIVE_VIEW);

    apply(rows.onParts(get(), ACTIVE_VIEW, whole([run('socket-1')], ACTIVE_VIEW)));
    apply(rows.onPage(get(), page, ACTIVE_VIEW, mark));
    expect(get().activeRuns.map((row) => row.key)).toEqual(['socket-1']);

    apply(rows.onPage(get(), page, ACTIVE_VIEW, rows.stamp(ACTIVE_VIEW)));
    expect(get().activeRuns.map((row) => row.key)).toEqual(['read-1']);
  });

  it("joins an epic's subtask rows from its parent view to the rows of the lists that hold the epic", () => {
    const parent: RunsQuery = { part: 'all', q: '', parent: 'epic-1' };
    const { rows, apply, get } = setup([parent]);
    apply(rows.onParts(get(), ACTIVE_VIEW, whole([run('epic-1')], ACTIVE_VIEW)));
    expect(get().activeRuns.map((row) => row.key)).toEqual(['epic-1']);

    apply(rows.onParts(get(), parent, whole([run('task-1', { parentKey: 'epic-1' })], parent)));
    expect(get().activeRuns.map((row) => row.key)).toEqual(['epic-1', 'task-1']);

    apply(rows.onParts(get(), parent, { rows: { changed: [], removed: ['task-1'], order: [] } }));
    expect(get().activeRuns.map((row) => row.key)).toEqual(['epic-1']);
  });

  it('takes a removed run out of every view', () => {
    const { rows, apply, get } = setup([]);
    apply(rows.onParts(get(), ACTIVE_VIEW, whole([run('a-1'), run('a-2')], ACTIVE_VIEW)));

    apply(rows.drop(get(), 'a-1'));

    expect(get().activeRuns.map((row) => row.key)).toEqual(['a-2']);
    expect(get().runs.map((row) => row.key)).toEqual(['a-2']);
  });
});
