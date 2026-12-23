import 'reflect-metadata';
import type { ReadinessId, ReadinessItem, ReadinessPart, ReadinessView } from '../contract/views/readiness';
import { LiveWatches } from '../live/watch-registry';
import { ReadinessWatch } from './watch';

const PERIOD_MS = 60_000;

const item = (id: ReadinessId, status: ReadinessItem['status'] = 'ok', line = `${id} line`): ReadinessItem => ({
  id,
  status,
  line,
  short: `${id} short`,
  action: `${id} action`,
});

const built = (checkedAt: string, ...items: ReadinessItem[]): ReadinessView => ({ items, checkedAt });

describe('ReadinessWatch', () => {
  let report: ReadinessView;
  /** What each login sees in place of the report's model-credential item. */
  let own: Record<string, ReadinessItem>;
  let rebuilds: number;
  let sent: Record<string, ReadinessPart[]>;
  let watches: LiveWatches;
  let watch: ReadinessWatch;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    report = built('t0', item('docker'), item('disk'), item('model-credential'));
    own = {};
    rebuilds = 0;
    sent = {};
    watches = new LiveWatches();
    for (const [id, login] of [
      ['a', 'ann'],
      ['b', 'bob'],
    ]) {
      sent[id] = [];
      watches.connect({
        id,
        login,
        emit: (_event, payload) => sent[id].push((payload as { part: ReadinessPart }).part),
      });
    }
    watch = new ReadinessWatch(
      watches,
      PERIOD_MS,
      async (login) => ({
        ...report,
        items: report.items.map((each) => (login && own[login] && each.id === 'model-credential' ? own[login] : each)),
      }),
      async () => {
        rebuilds += 1;
        rebuild(built(`t${rebuilds}`, ...report.items));
      },
    );
  });

  afterEach(() => {
    watch.stop();
    jest.useRealTimers();
  });

  /** A build that ended with this report: the watch is told what changed, and what it sends is flushed. */
  async function rebuiltWith(next: ReadinessView): Promise<void> {
    rebuild(next);
    await jest.advanceTimersByTimeAsync(0);
  }

  function rebuild(next: ReadinessView): void {
    const before = report;
    report = next;
    watch.rebuilt(before, next);
  }

  it('sends the whole report first', async () => {
    await watches.watch('a', 'readiness', {});

    expect(sent.a).toEqual([{ items: { items: report.items }, checkedAt: 't0' }]);
  });

  it('sends only the item that a rebuild changed, with the time of the report', async () => {
    await watches.watch('a', 'readiness', {});

    await rebuiltWith(built('t1', item('docker', 'fail'), item('disk'), item('model-credential')));

    expect(sent.a[1]).toEqual({
      items: { changed: [item('docker', 'fail')], removed: [], order: ['docker', 'disk', 'model-credential'] },
      checkedAt: 't1',
    });
  });

  it('sends the time alone when a rebuild changes no item', async () => {
    await watches.watch('a', 'readiness', {});

    await rebuiltWith(built('t1', ...report.items));

    expect(sent.a[1]).toEqual({ checkedAt: 't1' });
  });

  it('sends nothing for a rebuild that changes neither an item nor the time', async () => {
    await watches.watch('a', 'readiness', {});

    await rebuiltWith(built('t0', ...report.items));

    expect(sent.a).toHaveLength(1);
  });

  it('names an item that is gone in removed and keeps the order of the rest', async () => {
    await watches.watch('a', 'readiness', {});

    await rebuiltWith(built('t1', item('docker'), item('model-credential')));

    expect(sent.a[1]).toEqual({
      items: { changed: [], removed: ['disk'], order: ['docker', 'model-credential'] },
      checkedAt: 't1',
    });
  });

  it('gives each login its own model-credential item, and sends a changed one on the next rebuild', async () => {
    own = { ann: item('model-credential', 'fail', 'ann has none'), bob: item('model-credential', 'ok', 'bob has one') };
    await watches.watch('a', 'readiness', {});
    await watches.watch('b', 'readiness', {});
    expect(sent.a[0].items).toEqual({ items: [item('docker'), item('disk'), own.ann] });
    expect(sent.b[0].items).toEqual({ items: [item('docker'), item('disk'), own.bob] });

    own = { ...own, bob: item('model-credential', 'fail', 'bob lost it') };
    await rebuiltWith(built('t1', ...report.items));

    expect(sent.a[1]).toEqual({ checkedAt: 't1' });
    expect(sent.b[1]).toEqual({
      items: {
        changed: [item('model-credential', 'fail', 'bob lost it')],
        removed: [],
        order: ['docker', 'disk', 'model-credential'],
      },
      checkedAt: 't1',
    });
  });

  it('sends every item to a watcher that got an empty first report, when the build ends', async () => {
    report = { items: [], checkedAt: null };
    await watches.watch('a', 'readiness', {});
    expect(sent.a[0]).toEqual({ items: { items: [] }, checkedAt: null });

    await rebuiltWith(built('t1', item('docker'), item('disk')));

    expect(sent.a[1]).toEqual({
      items: { changed: [item('docker'), item('disk')], removed: [], order: ['docker', 'disk'] },
      checkedAt: 't1',
    });
  });

  it('rebuilds every minute while watched and stops when nobody watches', async () => {
    await watches.watch('a', 'readiness', {});

    await jest.advanceTimersByTimeAsync(PERIOD_MS);
    expect(rebuilds).toBe(1);
    expect(sent.a[1]).toEqual({ checkedAt: 't1' });

    watches.forget('a');
    await jest.advanceTimersByTimeAsync(3 * PERIOD_MS);
    expect(rebuilds).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('leaves no timer once stopped', async () => {
    await watches.watch('a', 'readiness', {});
    expect(jest.getTimerCount()).toBe(1);

    watch.stop();

    expect(jest.getTimerCount()).toBe(0);
  });
});
