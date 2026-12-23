import type { OverviewRange, OverviewView, RunsView } from '../../contract/api';
import { applyViewPart } from '../../contract/views/live-parts';
import type { ViewPart } from '../../contract/views/live';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { backgroundWork } from '../../core/runtime/background-work';
import type { AllTimeFactsService } from './all-time-facts';
import type { KeptOverview } from './figures/kept-overview';
import type { OverviewFigures } from './figures/overview-figures';
import { LivePush, type OverviewSocket } from './live-push';
import { NO_BACKLOGS } from './overview.spec-helpers';
import type { BacklogFacts } from './scopes/backlog-facts';
import type { AllTimeFacts } from './period/facts';
import type { OverviewService } from './overview.service';
import { backlogWritten, runChanged } from '../live.gateway.spec-helpers';

const VIEW = { runs: [] } as unknown as RunsView;
const FACTS = {} as AllTimeFacts;

/**
 * The collaborators of the push: figures that answer each range with the money it was told, a keeper of figures that
 * records what it was asked, and all-time facts that are counted or not.
 */
function setup() {
  const usd = { day: 1, week: 2, '30d': 3, all: 4 } as Record<OverviewRange, number>;
  const counted: string[] = [];
  const seeded: string[] = [];
  const moved: Array<{ keys: string[]; backlogChanged: boolean }> = [];
  const dropped: string[] = [];
  const kept = new Map<string, OverviewFigures>();
  const listeners = { kept: new Set<() => void>(), allTime: new Set<() => void>() };
  const state: { facts: AllTimeFacts | undefined } = { facts: FACTS };
  const backlogReads = { count: 0, current: 0, failing: false };
  const figuresOf = (range: OverviewRange) =>
    ({
      answer: () => ({ range, money: { code: usd[range] } }) as unknown as OverviewView,
    }) as unknown as OverviewFigures;
  const overview = {
    figuresOf: async (range: OverviewRange, tz: number) => {
      counted.push(`${range}|${tz}`);
      return figuresOf(range);
    },
  } as unknown as OverviewService;
  const keeper = {
    begin: () => new Set<string>(),
    release: () => undefined,
    seed: async (query: { range: OverviewRange; tz: number }, figures: OverviewFigures) => {
      seeded.push(`${query.range}|${query.tz}`);
      kept.set(`${query.range}|${query.tz}`, figures);
      return figures;
    },
    move: async (keys: string[], backlogChanged: boolean) => void moved.push({ keys, backlogChanged }),
    figures: (query: { range: OverviewRange; tz: number }) => kept.get(`${query.range}|${query.tz}`),
    drop: (query: { range: OverviewRange; tz: number }) => {
      dropped.push(`${query.range}|${query.tz}`);
      kept.delete(`${query.range}|${query.tz}`);
    },
    onCounted: (listener: () => void) => {
      listeners.kept.add(listener);
      return () => listeners.kept.delete(listener);
    },
  } as unknown as KeptOverview;
  const allTime = {
    of: async () => FACTS,
    current: () => state.facts,
    onCounted: (listener: () => void) => {
      listeners.allTime.add(listener);
      return () => listeners.allTime.delete(listener);
    },
  } as unknown as AllTimeFactsService;
  const backlogs = {
    reread: async () => {
      backlogReads.count += 1;
      if (backlogReads.failing) throw new Error('the database is busy');
      return NO_BACKLOGS;
    },
    current: async () => {
      backlogReads.current += 1;
      return NO_BACKLOGS;
    },
    blockCostsOf: async () => NO_BACKLOGS.costs,
  } as unknown as BacklogFacts;
  const push = new LivePush(overview, keeper, allTime, new FakeClock(), backlogs);
  return { push, usd, counted, seeded, moved, dropped, kept, listeners, state, backlogReads };
}

function socketOf(id: string) {
  const sent: OverviewView[] = [];
  const entries: Array<{ range: string; part: ViewPart<OverviewView> }> = [];
  let shown: OverviewView | null = null;
  // `sent` is what the page shows after each message: the parts applied to what it held.
  const socket: OverviewSocket = {
    id,
    emit: (_event, entry) => {
      entries.push(entry);
      shown = applyViewPart(shown, entry.part);
      sent.push(shown as OverviewView);
    },
  };
  return { socket, sent, entries };
}

const answering = (code: number) =>
  ({ answer: () => ({ range: 'week', money: { code } }) }) as unknown as OverviewFigures;

describe('LivePush', () => {
  it('sends a socket its answer at once and seeds the kept figures with the ones it counted', async () => {
    const { push, seeded, counted } = setup();
    const { socket, sent } = socketOf('a');

    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);

    expect(sent).toMatchObject([{ range: 'week' }]);
    expect(counted).toEqual(['week|0']);
    expect(seeded).toEqual(['week|0']);
  });

  it('sends the first answer as the whole view in a part, with the range it answers', async () => {
    const { push } = setup();
    const { socket, entries } = socketOf('a');

    await push.watch(socket, { range: '30d', tz: 0 }, VIEW);

    expect(entries).toEqual([{ range: '30d', part: { view: expect.objectContaining({ range: '30d' }) } }]);
  });

  it('moves the kept figures by the changed keys and sends each socket only an answer that changed', async () => {
    const { push, usd, counted, moved, kept } = setup();
    const first = socketOf('a');
    const second = socketOf('b');
    await push.watch(first.socket, { range: 'week', tz: -60 }, VIEW);
    await push.watch(second.socket, { range: 'week', tz: -60 }, VIEW);
    counted.length = 0;

    await push.refresh(VIEW, [runChanged('run-1')], []);
    expect(moved).toEqual([{ keys: ['run-1'], backlogChanged: false }]);
    expect(counted).toEqual([]);
    expect([first.sent.length, second.sent.length]).toEqual([1, 1]);

    usd.week = 9;
    kept.set('week|-60', answering(9));
    await push.refresh(VIEW, [], []);
    expect(first.sent).toMatchObject([{ money: { code: 2 } }, { money: { code: 9 } }]);
    expect(second.sent).toHaveLength(2);
  });

  it('moves and reads nothing for a change that no figure shows, and sends nothing', async () => {
    const { push, moved, backlogReads } = setup();
    const { socket, entries } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    const readsBefore = backlogReads.count;

    await push.refresh(
      VIEW,
      [
        { kind: 'run', key: 'run-1', columns: ['agentCalls'] },
        { kind: 'agent', key: 'run-1', step: 'plan' },
      ],
      [],
    );

    expect(moved).toEqual([{ keys: [], backlogChanged: false }]);
    expect(backlogReads.count).toBe(readsBefore);
    expect(entries).toHaveLength(1);
  });

  it('reads the backlog facts again once for a backlog change or a merge, and not for a figure change alone', async () => {
    const { push, moved, backlogReads } = setup();
    await push.watch(socketOf('a').socket, { range: 'week', tz: 0 }, VIEW);
    const start = backlogReads.count;

    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['spentUsd'] }], []);
    expect(backlogReads.count).toBe(start);

    await push.refresh(VIEW, [], [backlogWritten()]);
    expect(backlogReads.count).toBe(start + 1);
    expect(moved.at(-1)).toEqual({ keys: [], backlogChanged: true });

    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['mergeOutcome'] }], []);
    expect(backlogReads.count).toBe(start + 2);
  });

  it('answers a socket with another range or time zone by its own query', async () => {
    const { push } = setup();
    const week = socketOf('a');
    const day = socketOf('b');
    await push.watch(week.socket, { range: 'week', tz: 0 }, VIEW);
    await push.watch(day.socket, { range: 'day', tz: 120 }, VIEW);

    await push.refresh(VIEW, [runChanged('run-1')], []);

    expect([week.sent.length, day.sent.length]).toEqual([1, 1]);
  });

  it('replaces the query of a socket that asks again and drops the one nobody watches', async () => {
    const { push, dropped } = setup();
    const { socket, sent } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    await push.watch(socket, { range: 'all', tz: 0 }, VIEW);

    expect(dropped).toEqual(['week|0']);
    expect(sent.map(({ range }) => range)).toEqual(['week', 'all']);
  });

  it('keeps a query another socket still watches', async () => {
    const { push, dropped } = setup();
    await push.watch(socketOf('a').socket, { range: 'week', tz: 0 }, VIEW);
    await push.watch(socketOf('b').socket, { range: 'week', tz: 0 }, VIEW);

    push.forget('a');
    expect(dropped).toEqual([]);
    push.forget('b');
    expect(dropped).toEqual(['week|0']);
  });

  it('forgets a socket on disconnect: it is no longer answered and gets nothing', async () => {
    const { push, kept, usd } = setup();
    const { socket, sent } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);

    push.forget('a');
    usd.week = 9;
    kept.set('week|0', answering(9));
    await push.refresh(VIEW, [runChanged('run-1')], []);

    expect(sent).toHaveLength(1);
  });

  it('sends nothing to a socket that left while its first answer was worked out, and keeps nothing for it', async () => {
    const { push, seeded } = setup();
    const { socket, sent } = socketOf('a');

    const watching = push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    push.forget('a');
    await watching;

    expect(sent).toEqual([]);
    expect(seeded).toEqual([]);
  });

  it('does not answer a query that is being counted, and answers it when its count ends', async () => {
    const { push, kept, state, listeners } = setup();
    const { socket, sent } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    kept.delete('week|0');

    await push.refresh(VIEW, [runChanged('run-1')], []);
    expect(sent).toHaveLength(1);

    kept.set('week|0', answering(5));
    // The first read of the all-time facts happens inside the first pass, after its kept figures are read: the read
    // moves the figures on and fires the all-time listener, which queues a second pass from inside the first one.
    let fired = false;
    Object.defineProperty(state, 'facts', {
      get: () => {
        if (!fired) {
          fired = true;
          kept.set('week|0', answering(7));
          listeners.allTime.forEach((listener) => listener());
        }
        return FACTS;
      },
    });
    listeners.kept.forEach((listener) => listener());
    await backgroundWork.settled(); // waits for both passes
    expect(sent).toMatchObject([{ money: { code: 2 } }, { money: { code: 5 } }, { money: { code: 7 } }]);
  });

  it('does not answer a query before the all-time facts are counted, and answers it when they are', async () => {
    const { push, kept, state, listeners } = setup();
    const { socket, sent } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    state.facts = undefined;
    kept.set('week|0', answering(9));

    await push.refresh(VIEW, [runChanged('run-1')], []);
    expect(sent).toHaveLength(1);

    state.facts = FACTS;
    listeners.allTime.forEach((listener) => listener());
    await backgroundWork.settled(); // waits for the pass the listener started
    expect(sent).toMatchObject([{ money: { code: 2 } }, { money: { code: 9 } }]);
  });

  it('stops listening to the owners when the module closes', async () => {
    const { push, listeners } = setup();

    await push.onModuleDestroy();

    expect([listeners.kept.size, listeners.allTime.size]).toEqual([0, 0]);
  });

  it('sends only the changed top-level parts after the whole first view, and the whole view again after a re-watch', async () => {
    const { push, kept } = setup();
    const { socket, entries } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    kept.set('week|0', answering(9));

    await push.refresh(VIEW, [runChanged('run-1')], []);
    expect(entries).toEqual([
      { range: 'week', part: { view: expect.anything() } },
      { range: 'week', part: { changed: { money: { code: 9 } }, removed: [] } },
    ]);

    await push.refresh(VIEW, [runChanged('run-1')], []);
    expect(entries).toHaveLength(2);

    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    expect(entries.at(-1)).toEqual({ range: 'week', part: { view: expect.anything() } });
  });

  describe('the minute answer', () => {
    const MINUTE = 60_000;

    beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] }));
    afterEach(() => jest.useRealTimers());

    it('has the minute answer sent once the register is settled, when the timer is advanced without awaiting', async () => {
      const { push, kept } = setup();
      const { socket, entries } = socketOf('a');
      await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
      await push.refresh(VIEW, [], []);
      kept.set('week|0', answering(9));

      jest.advanceTimersByTime(MINUTE);
      await backgroundWork.settled();

      expect(entries.at(-1)).toEqual({ range: 'week', part: { changed: { money: { code: 9 } }, removed: [] } });
    });

    it('sends only the changed parts of a minute answer, and reads the backlog facts again', async () => {
      const { push, kept, backlogReads } = setup();
      const { socket, entries } = socketOf('a');
      await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
      await push.refresh(VIEW, [], []);
      const readsBefore = backlogReads.count;
      kept.set('week|0', answering(9));

      await jest.advanceTimersByTimeAsync(MINUTE);

      expect(entries.at(-1)).toEqual({ range: 'week', part: { changed: { money: { code: 9 } }, removed: [] } });
      expect(backlogReads.count).toBe(readsBefore + 1);
    });

    it('answers a watched query again after a minute and sends it only when its JSON changed', async () => {
      const { push, kept, backlogReads } = setup();
      const { socket, sent } = socketOf('a');
      await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
      await push.refresh(VIEW, [], []);

      await jest.advanceTimersByTimeAsync(MINUTE);
      expect(sent).toHaveLength(1);
      const readsBefore = backlogReads.count;

      kept.set('week|0', answering(9));
      await jest.advanceTimersByTimeAsync(MINUTE);
      expect(sent).toMatchObject([{ money: { code: 2 } }, { money: { code: 9 } }]);
      expect(backlogReads.count).toBeGreaterThan(readsBefore);
    });

    it('does nothing before the first run list is known', async () => {
      const { push, backlogReads } = setup();
      await push.watch(socketOf('a').socket, { range: 'week', tz: 0 }, VIEW);
      const readsBefore = backlogReads.count;

      await jest.advanceTimersByTimeAsync(MINUTE);

      expect(backlogReads.count).toBe(readsBefore);
    });

    it('keeps its timer after a pass that failed, and answers at the next minute', async () => {
      const { push, kept, backlogReads } = setup();
      const { socket, sent } = socketOf('a');
      await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
      await push.refresh(VIEW, [], []);
      kept.set('week|0', answering(9));

      backlogReads.failing = true;
      await jest.advanceTimersByTimeAsync(MINUTE);
      expect(sent).toHaveLength(1);

      backlogReads.failing = false;
      await jest.advanceTimersByTimeAsync(MINUTE);
      expect(sent).toMatchObject([{ money: { code: 2 } }, { money: { code: 9 } }]);
    });

    it('stops when the last watch ends', async () => {
      const { push, backlogReads } = setup();
      await push.watch(socketOf('a').socket, { range: 'week', tz: 0 }, VIEW);
      await push.watch(socketOf('b').socket, { range: 'week', tz: 0 }, VIEW);
      await push.refresh(VIEW, [], []);

      push.forget('a');
      await jest.advanceTimersByTimeAsync(MINUTE);
      const readsBefore = backlogReads.count;
      expect(readsBefore).toBeGreaterThan(0);

      push.forget('b');
      await jest.advanceTimersByTimeAsync(MINUTE * 3);
      expect(backlogReads.count).toBe(readsBefore);
    });

    it('stops when the module closes', async () => {
      const { push, backlogReads } = setup();
      await push.watch(socketOf('a').socket, { range: 'week', tz: 0 }, VIEW);
      await push.refresh(VIEW, [], []);

      await push.onModuleDestroy();
      const readsBefore = backlogReads.count;
      await jest.advanceTimersByTimeAsync(MINUTE * 3);

      expect(backlogReads.count).toBe(readsBefore);
    });
  });
});
