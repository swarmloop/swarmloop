import type { RunSummary } from '../../../contract/api';
import { applyListPart, applyViewPart } from '../../../contract/views/live-parts';
import type { LiveChange } from '../../../live/change';
import { LiveWatches } from '../../../live/watch-registry';
import { pageOf } from './page';
import { runsWatch } from './runs-watch';
import type { RunsQuery } from '../../../contract/views/run-list';

const row = (key: string, extra: Partial<RunSummary> = {}): RunSummary =>
  ({ title: key, name: key, state: 'working', createdAt: '2026-01-01T00:00:00Z', key, ...extra }) as RunSummary;

const changed = (key: string): LiveChange => ({ kind: 'run', key, columns: ['state'] });

interface Sent {
  query: RunsQuery;
  rows?: unknown;
  page?: unknown;
}

function setup(first: RunSummary[]) {
  const held = { rows: first };
  const watches = new LiveWatches();
  watches.define(
    'runs',
    runsWatch(() => Promise.resolve(held.rows)),
  );
  const sent: Sent[] = [];
  watches.connect({ id: 's', login: null, emit: (_event, payload) => void sent.push(payload as Sent) });
  return { watches, sent, held };
}

describe('the runs watch', () => {
  it('sends the whole page of each watched query first: its rows and the rest of the page', async () => {
    const { watches, sent } = setup([row('a'), row('b', { state: 'done' })]);
    await watches.watch('s', 'runs', { part: 'active', q: '' });
    await watches.watch('s', 'runs', { part: 'done', q: '' });
    expect(sent).toEqual([
      {
        query: { part: 'active', q: '' },
        rows: { items: [row('a')] },
        page: { view: expect.objectContaining({ counts: expect.objectContaining({ active: 1, done: 1 }) }) },
      },
      {
        query: { part: 'done', q: '' },
        rows: { items: [row('b', { state: 'done' })] },
        page: { view: expect.objectContaining({ next: null, previous: null }) },
      },
    ]);
  });

  it('sends only the changed row and the changed counts after a run change, and nothing before one', async () => {
    const { watches, sent, held } = setup([row('a'), row('b')]);
    await watches.watch('s', 'runs', { part: 'active', q: '' });
    sent.length = 0;
    await watches.onBatch([], []);
    held.rows = [row('a', { title: 'new' }), row('b'), row('c')];
    await watches.onBatch([changed('a'), changed('c')], []);
    expect(sent).toHaveLength(1);
    expect(sent[0].rows).toEqual({
      changed: [row('a', { title: 'new' }), row('c')],
      removed: [],
      order: ['a', 'b', 'c'],
    });
    expect(sent[0].page).toEqual({ changed: { counts: expect.objectContaining({ active: 3 }) }, removed: [] });
  });

  it('sends a removed row and a reordered list, and only the parts that moved', async () => {
    const { watches, sent, held } = setup([row('a'), row('b'), row('c')]);
    await watches.watch('s', 'runs', { part: 'active', q: '' });
    sent.length = 0;
    held.rows = [row('c'), row('a')];
    await watches.onBatch([changed('b')], []);
    expect(sent[0].rows).toEqual({ changed: [], removed: ['b'], order: ['c', 'a'] });
    sent.length = 0;
    held.rows = [row('a'), row('c')];
    await watches.onBatch([changed('a')], []);
    expect(sent).toHaveLength(1);
    expect(sent[0].page).toBeUndefined();
    expect(sent[0].rows).toEqual({ changed: [], removed: [], order: ['a', 'c'] });
  });

  it('sends nothing for a run change that moves neither the rows nor the page of a query', async () => {
    const { watches, sent } = setup([row('a'), row('b', { state: 'done' })]);
    await watches.watch('s', 'runs', { part: 'active', q: 'a' });
    sent.length = 0;
    await watches.onBatch([changed('a')], []);
    expect(sent).toEqual([]);
  });

  it('keeps a filtered, searched, paged and parent query current, each with its own rows', async () => {
    const epic = row('epic', { taskCounts: { running: 1 } });
    const rows = [
      epic,
      row('sub', { parentKey: 'epic' }),
      row('x', { backlog: { name: 'shop', milestone: null, task: 'x' } }),
    ];
    const { watches, sent, held } = setup(rows);
    const queries: RunsQuery[] = [
      { part: 'active', q: '', backlog: 'shop' },
      { part: 'active', q: 'epic' },
      { part: 'all', q: '', cursor: undefined },
      { part: 'all', q: '', parent: 'epic' },
    ];
    for (const query of queries) await watches.watch('s', 'runs', query);
    const held0 = new Map<string, { rows: RunSummary[] | null }>();
    const apply = (entry: Sent) => {
      const key = JSON.stringify(entry.query);
      const next = applyListPart(held0.get(key)?.rows ?? null, entry.rows as never, (item: RunSummary) => item.key);
      held0.set(key, { rows: next });
    };
    sent.forEach(apply);
    held.rows = [epic, row('sub', { parentKey: 'epic', title: 'later' }), rows[2]];
    sent.length = 0;
    await watches.onBatch([changed('sub')], []);
    sent.filter((entry) => entry.rows).forEach(apply);
    for (const query of queries) {
      expect(held0.get(JSON.stringify(query))?.rows).toEqual(pageOf(held.rows, query).runs);
    }
    expect(sent.map((entry) => entry.query)).toEqual([{ part: 'all', q: '', parent: 'epic' }]);
  });

  it('lets a client rebuild the page from the first message and the parts', async () => {
    const { watches, sent, held } = setup([row('a')]);
    const query: RunsQuery = { part: 'active', q: '' };
    await watches.watch('s', 'runs', query);
    held.rows = [row('b'), row('a', { state: 'done' })];
    await watches.onBatch([changed('b'), changed('a')], []);
    let rows: RunSummary[] | null = null;
    let page: object | null = null;
    for (const entry of sent as Array<{ rows?: never; page?: never }>) {
      if (entry.rows) rows = applyListPart(rows, entry.rows, (item: RunSummary) => item.key);
      if (entry.page) page = applyViewPart(page, entry.page);
    }
    const { runs, ...rest } = pageOf(held.rows, query);
    expect(rows).toEqual(runs);
    expect(page).toEqual(rest);
  });

  it('works a query out once for a batch, however many sockets watch it, and again for the next batch', async () => {
    const held = { rows: [row('a')] };
    const watches = new LiveWatches();
    const reads = jest.fn(() => Promise.resolve(held.rows));
    watches.define('runs', runsWatch(reads));
    for (const id of ['s1', 's2']) {
      watches.connect({ id, login: null, emit: () => undefined });
      await watches.watch(id, 'runs', { part: 'active', q: '' });
    }
    reads.mockClear();

    held.rows = [row('a'), row('b')];
    await watches.onBatch([changed('b')], []);
    expect(reads).toHaveBeenCalledTimes(1);

    held.rows = [row('a'), row('b'), row('c')];
    await watches.onBatch([changed('c')], []);
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it('gives a socket that joins a held query the page as of the last part, whole', async () => {
    const { watches, held } = setup([row('a')]);
    const query: RunsQuery = { part: 'active', q: '' };
    await watches.watch('s', 'runs', query);
    held.rows = [row('b'), row('a', { state: 'done' })];
    await watches.onBatch([changed('b'), changed('a')], []);
    const joined: Sent[] = [];
    watches.connect({ id: 'late', login: null, emit: (_event, payload) => void joined.push(payload as Sent) });
    await watches.watch('late', 'runs', query);
    const { runs, ...rest } = pageOf(held.rows, query);
    expect(joined).toEqual([{ query, rows: { items: runs }, page: { view: rest } }]);
  });
});
