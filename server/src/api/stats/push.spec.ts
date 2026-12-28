import type { PeriodFigures, PeriodWindow } from '../../history/stats/page/period-figures';
import type { StatsPage, StatsRangeWord } from '../../contract/views/stats';
import type { LiveStats, ViewPart } from '../../contract/views/live';
import type { RunSummary } from '../../contract/views/run-summary';
import { applyViewPart } from '../../contract/views/live-parts';
import { emptyChange, type BacklogChange, type LiveChange } from '../../live/change';
import { backgroundWork } from '../../core/runtime/background-work';
import type { PeriodSlot } from './page/held';
import { StatsPush, type StatsQuery } from './push';
import type { StatsHold, StatsPageReport } from './page/report';

type Sent = { socket: string; range: StatsRangeWord; part: ViewPart<StatsPage> };
type Failure = { socket: string; range: StatsRangeWord; failed: string };

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Now is 5 November 2026 at noon UTC; the current period is the 30 days up to today, the one before the 30 days before that. */
const NOW = Date.parse('2026-11-05T12:00:00.000Z');
const CURRENT: PeriodWindow = {
  fromUtc: '2026-10-07T00:00:00.000Z',
  toUtc: '2026-11-06T00:00:00.000Z',
  tzOffset: 0,
  unit: 'day',
};
const PREVIOUS: PeriodWindow = {
  fromUtc: '2026-09-07T00:00:00.000Z',
  toUtc: '2026-10-07T00:00:00.000Z',
  tzOffset: 0,
  unit: 'day',
};

/** A page whose only figure the specs watch is its run count. */
const page = (total: number) => ({ runs: { total } }) as unknown as StatsPage;
const visit: LiveChange = { kind: 'visit', key: 'run-1', step: 'implement' };
const finished: LiveChange = { kind: 'run', key: 'run-1', columns: ['status', 'spentUsd'] };
const planned: BacklogChange = { ...emptyChange('web'), milestones: [2] };
/** The run list's row of a run that started at `createdAt`. */
const row = (key: string, createdAt: number) =>
  ({ key, createdAt: new Date(createdAt).toISOString(), state: 'running' }) as unknown as RunSummary;

/**
 * A report that answers the page the spec sets. It reads both periods, and the names of the check commands the spec sets,
 * through the hold it is given, as the real report does, and records each read. It records the queries it was asked and
 * fails for the ranges the spec names.
 */
function setup() {
  const sent: Sent[] = [];
  const failures: Failure[] = [];
  const asked: StatsQuery[] = [];
  const reads: (PeriodSlot | 'names')[] = [];
  const state = { next: page(1), failing: false, failRange: null as StatsRangeWord | null, commands: [] as string[] };
  const report = {
    report: async (query: StatsQuery, hold: StatsHold) => {
      asked.push(query);
      if (state.failing || query.range === state.failRange) throw new Error('the database is busy');
      const next = state.next;
      for (const [slot, window] of [
        ['current', CURRENT],
        ['previous', PREVIOUS],
      ] as const) {
        await hold.period(slot, window, async () => {
          reads.push(slot);
          return {} as unknown as PeriodFigures;
        });
      }
      if (state.commands.length > 0) {
        await hold.names(state.commands, async () => {
          reads.push('names');
          return new Map();
        });
      }
      return next;
    },
  } as unknown as StatsPageReport;
  const push = new StatsPush(report);
  const socket = (id: string) => ({
    id,
    emit: (_event: 'stats', entry: LiveStats) =>
      void ('failed' in entry ? failures.push({ socket: id, ...entry }) : sent.push({ socket: id, ...entry })),
  });
  return { push, socket, sent, failures, asked, reads, state };
}

describe('StatsPush', () => {
  it('sends the whole page first, then only the parts that changed for a stored visit', async () => {
    const { push, socket, sent, state } = setup();
    await push.watch(socket('a'), { range: '7d', tz: 0 });
    state.next = page(2);

    await push.refresh([visit], [], []);

    expect(sent).toEqual([
      { socket: 'a', range: '7d', part: { view: page(1) } },
      { socket: 'a', range: '7d', part: { changed: { runs: { total: 2 } }, removed: [] } },
    ]);
    await push.onModuleDestroy();
  });

  it.each<[string, LiveChange[], BacklogChange[]]>([
    ['a stored visit', [visit], []],
    ['a run whose status and figure columns changed', [finished], []],
    ['a loop row', [{ kind: 'loop', key: 'run-1' }], []],
    ['a planner turn cost, a backlog change with milestones', [], [planned]],
  ])('works the page out again for %s', async (_name, changes, backlogChanges) => {
    const { push, socket, asked } = setup();
    await push.watch(socket('a'), { range: 'all', tz: 60 });

    await push.refresh(changes, backlogChanges, []);

    expect(asked).toHaveLength(2);
  });

  it.each<[string, LiveChange[], BacklogChange[]]>([
    ['a document', [{ kind: 'document', key: 'run-1', document: 'plan' }], []],
    ['a label', [{ kind: 'label', key: 'run-1' }], []],
    ['a run column Stats does not show', [{ kind: 'run', key: 'run-1', columns: ['updatedAt'] }], []],
    ['a backlog change without milestones', [], [{ ...emptyChange('web'), tasks: ['task'] }]],
  ])('reads nothing for %s', async (_name, changes, backlogChanges) => {
    const { push, socket, asked, sent, state } = setup();
    await push.watch(socket('a'), { range: 'all', tz: 0 });
    state.next = page(9);

    await push.refresh(changes, backlogChanges, []);

    expect(asked).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it('sends nothing when the answer is the one the socket has', async () => {
    const { push, socket, sent } = setup();
    await push.watch(socket('a'), { range: 'all', tz: 0 });

    await push.refresh([visit], [], []);

    expect(sent).toHaveLength(1);
  });

  it('sends the whole page again to a socket that asks again, and the new query replaces the old one', async () => {
    const { push, socket, sent, asked, state } = setup();
    await push.watch(socket('a'), { range: '7d', tz: 0 });
    await push.watch(socket('a'), { range: '30d', tz: 0 });
    state.next = page(3);

    await push.refresh([visit], [], []);

    expect(sent.map(({ range, part }) => [range, 'view' in part])).toEqual([
      ['7d', true],
      ['30d', true],
      ['30d', false],
    ]);
    expect(asked.slice(-1)).toEqual([{ range: '30d', tz: 0 }]);
  });

  it('answers a socket that was forgotten no more', async () => {
    const { push, socket, sent, asked, state } = setup();
    await push.watch(socket('a'), { range: 'all', tz: 0 });
    push.forget('a');
    state.next = page(4);

    await push.refresh([visit], [], []);

    expect(sent).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  it('works one report out for two sockets on one query, and one for each other query', async () => {
    const { push, socket, sent, asked, state } = setup();
    await push.watch(socket('a'), { range: 'all', tz: 0 });
    await push.watch(socket('b'), { range: 'all', tz: 0 });
    await push.watch(socket('c'), { range: 'all', tz: 60 });
    asked.length = 0;
    state.next = page(5);

    await push.refresh([visit], [], []);

    expect(asked).toEqual([
      { range: 'all', tz: 0 },
      { range: 'all', tz: 60 },
    ]);
    expect(sent.slice(-3).map(({ socket: id, part }) => [id, applyViewPart(page(1), part)?.runs])).toEqual([
      ['a', { total: 5 }],
      ['b', { total: 5 }],
      ['c', { total: 5 }],
    ]);
  });

  it('sends nothing to a socket that left while its report was read', async () => {
    const { push, socket, sent } = setup();
    const asking = push.watch(socket('a'), { range: 'all', tz: 0 });
    push.forget('a');

    await asking;

    expect(sent).toEqual([]);
  });

  it('logs a report that fails and answers again at the next change', async () => {
    const { push, socket, sent, state } = setup();
    await push.watch(socket('a'), { range: 'all', tz: 0 });
    state.failing = true;
    await push.refresh([visit], [], []);
    state.failing = false;
    state.next = page(6);

    await push.refresh([visit], [], []);

    expect(sent.map(({ part }) => ('view' in part ? 'whole' : 'changed'))).toEqual(['whole', 'changed']);
  });

  it('tells a socket that its page could not be worked out, and sends the whole page when it watches again', async () => {
    const { push, socket, sent, failures, state } = setup();
    state.failing = true;
    await push.watch(socket('a'), { range: '7d', tz: 0 });

    expect(failures).toEqual([{ socket: 'a', range: '7d', failed: 'the report could not be worked out' }]);
    expect(sent).toEqual([]);

    state.failing = false;
    await push.watch(socket('a'), { range: '7d', tz: 0 });

    expect(sent.map(({ part }) => ('view' in part ? 'whole' : 'changed'))).toEqual(['whole']);
  });

  it('tells only the sockets of a query that failed at a change; the other queries still get their answer', async () => {
    const { push, socket, sent, failures, state } = setup();
    await push.watch(socket('a'), { range: '7d', tz: 0 });
    await push.watch(socket('b'), { range: '30d', tz: 0 });
    state.next = page(5);
    state.failRange = '7d';

    await push.refresh([visit], [], []);

    expect(failures.map(({ socket: id }) => id)).toEqual(['a']);
    expect(sent.map(({ socket: id, part }) => [id, 'view' in part ? 'whole' : 'changed'])).toEqual([
      ['a', 'whole'],
      ['b', 'whole'],
      ['b', 'changed'],
    ]);
  });

  it('shares one pass between the changes that come while a pass waits for the one before it', async () => {
    const { push, socket, asked, state } = setup();
    await push.watch(socket('a'), { range: 'all', tz: 0 });
    asked.length = 0;
    state.next = page(8);

    await Promise.all([push.refresh([visit], [], []), push.refresh([visit], [], []), push.refresh([visit], [], [])]);

    expect(asked).toHaveLength(1);
  });

  it('settles when a refresh that nobody awaited has sent its changed part', async () => {
    const { push, socket, sent, state } = setup();
    await push.watch(socket('a'), { range: 'all', tz: 0 });
    state.next = page(9);

    void push.refresh([visit], [], []);
    await backgroundWork.settled();

    expect(sent.map(({ part }) => ('view' in part ? 'whole' : 'changed'))).toEqual(['whole', 'changed']);
  });

  it('settles only when a refresh queued behind a running pass is done too, and one queued from inside that pass', async () => {
    const { push, socket, sent, state } = setup();
    const watcher = socket('a');
    await push.watch(watcher, { range: 'all', tz: 0 });
    // The socket asks again while the second pass sends its part, so a third pass is queued from inside that pass.
    const sendTo = watcher.emit;
    let requested = false;
    watcher.emit = (event, entry) => {
      sendTo(event, entry);
      if (!requested && sent.length === 3) {
        requested = true;
        state.next = page(12);
        void push.refresh([visit], [], []);
      }
    };
    state.next = page(10);
    void push.refresh([visit], [], []);
    await Promise.resolve();
    state.next = page(11);
    void push.refresh([visit], [], []);

    await backgroundWork.settled();

    expect(sent.at(-1)?.part).toEqual({ changed: { runs: { total: 12 } }, removed: [] });
  });
});

describe('StatsPush held periods', () => {
  it('reads no period before for a live change of a run started today, and reads the period before again for a run of it', async () => {
    const { push, socket, reads } = setup();
    await push.watch(socket('a'), { range: '30d', tz: 0 });
    expect(reads).toEqual(['current', 'previous']);
    reads.length = 0;

    await push.refresh([{ kind: 'run', key: 'today', columns: ['status'] }], [], [row('today', NOW - HOUR)]);
    expect(reads).toEqual(['current']);
    reads.length = 0;

    await push.refresh([{ kind: 'run', key: 'older', columns: ['status'] }], [], [row('older', NOW - 45 * DAY)]);
    expect(reads).toEqual(['previous']);
    await push.onModuleDestroy();
  });

  it('reads both periods again when a run is taken away, since its window is not known', async () => {
    const { push, socket, reads } = setup();
    await push.watch(socket('a'), { range: '30d', tz: 0 });
    reads.length = 0;

    await push.refresh([{ kind: 'removed', key: 'gone' }], [], []);

    expect(reads).toEqual(['current', 'previous']);
    await push.onModuleDestroy();
  });
});

describe('StatsPush held check names', () => {
  it('reads the check names again only when a check returns or a run ends', async () => {
    const { push, socket, reads, state } = setup();
    state.commands = ['npm test'];
    await push.watch(socket('a'), { range: '30d', tz: 0 });
    expect(reads.filter((read) => read === 'names')).toHaveLength(1);
    reads.length = 0;

    await push.refresh([{ kind: 'run', key: 'today', columns: ['status'] }], [], [row('today', NOW - HOUR)]);
    expect(reads).not.toContain('names');

    await push.refresh([{ kind: 'loop', key: 'today' }], [], [row('today', NOW - HOUR)]);
    expect(reads).toContain('names');
    reads.length = 0;

    await push.refresh([{ kind: 'run', key: 'today', columns: ['status', 'endedAt'] }], [], [row('today', NOW - HOUR)]);
    expect(reads).toContain('names');
    await push.onModuleDestroy();
  });
});
