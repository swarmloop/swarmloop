import type { OverviewRange, OverviewView, RunsView } from '../../contract/api';
import type { ViewPart } from '../../contract/views/live';
import { applyViewPart } from '../../contract/views/live-parts';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { backgroundWork } from '../../core/runtime/background-work';
import { backlogWritten, runChanged } from '../live.gateway.spec-helpers';
import type { AllTimeFactsService } from './all-time-facts';
import type { OverviewFigures } from './figures/overview-figures';
import { LivePush, type OverviewSocket } from './live-push';
import type { OverviewService } from './overview.service';
import { NO_BACKLOGS } from './overview.spec-helpers';
import type { AllTimeFacts } from './period/facts';
import type { BacklogFacts } from './scopes/backlog-facts';

const VIEW = { runs: [] } as unknown as RunsView;
const FACTS = {} as AllTimeFacts;

/**
 * The collaborators of the push: an Overview service whose answer is the money it was told and which records what it was
 * asked, all-time facts, and backlog facts that count their reads.
 */
function setup() {
  const usd = { day: 1, week: 2, '30d': 3, all: 4 } as Record<OverviewRange, number>;
  const answered: string[] = [];
  const figured: string[] = [];
  const backlogReads = { reread: 0, current: 0, failing: false };
  const answerOf = (range: OverviewRange) => ({ range, money: { code: usd[range] } }) as unknown as OverviewView;
  const overview = {
    answer: async (_view: RunsView, range: OverviewRange, tz: number) => {
      answered.push(`${range}|${tz}`);
      return answerOf(range);
    },
    figuresOf: async (range: OverviewRange, tz: number) => {
      figured.push(`${range}|${tz}`);
      return { answer: () => answerOf(range) } as unknown as OverviewFigures;
    },
  } as unknown as OverviewService;
  const allTime = { of: async () => FACTS } as unknown as AllTimeFactsService;
  const backlogs = {
    reread: async () => {
      backlogReads.reread += 1;
      if (backlogReads.failing) throw new Error('the database is busy');
      return NO_BACKLOGS;
    },
    current: async () => {
      backlogReads.current += 1;
      return NO_BACKLOGS;
    },
    blockCostsOf: async () => NO_BACKLOGS.costs,
  } as unknown as BacklogFacts;
  const push = new LivePush(overview, allTime, new FakeClock(), backlogs);
  return { push, usd, answered, figured, backlogReads };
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

describe('LivePush', () => {
  it('sends a socket its answer at once, as the whole view in a part with the range it answers', async () => {
    const { push, answered } = setup();
    const { socket, entries } = socketOf('a');

    await push.watch(socket, { range: '30d', tz: 0 }, VIEW);

    expect(entries).toEqual([{ range: '30d', part: { view: expect.objectContaining({ range: '30d' }) } }]);
    expect(answered).toEqual(['30d|0']);
  });

  it('answers each distinct query once for a change that moves a figure, and sends each socket only what changed', async () => {
    const { push, usd, figured } = setup();
    const first = socketOf('a');
    const second = socketOf('b');
    const other = socketOf('c');
    await push.watch(first.socket, { range: 'week', tz: -60 }, VIEW);
    await push.watch(second.socket, { range: 'week', tz: -60 }, VIEW);
    await push.watch(other.socket, { range: 'day', tz: 0 }, VIEW);

    await push.refresh(VIEW, [runChanged('run-1')], []);
    expect(figured.sort()).toEqual(['day|0', 'week|-60']);
    expect([first.sent.length, second.sent.length, other.sent.length]).toEqual([1, 1, 1]);

    usd.week = 9;
    await push.refresh(VIEW, [runChanged('run-1')], []);
    expect(first.entries.at(-1)).toEqual({ range: 'week', part: { changed: { money: { code: 9 } }, removed: [] } });
    expect(second.sent).toMatchObject([{ money: { code: 2 } }, { money: { code: 9 } }]);
    expect(other.sent).toHaveLength(1);
  });

  it('answers and reads nothing for a change that no figure shows', async () => {
    const { push, figured, backlogReads } = setup();
    const { socket, entries } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    const before = { ...backlogReads };

    await push.refresh(
      VIEW,
      [
        { kind: 'run', key: 'run-1', columns: ['agentCalls'] },
        { kind: 'agent', key: 'run-1', step: 'plan' },
      ],
      [],
    );

    expect(figured).toEqual([]);
    expect(backlogReads).toEqual(before);
    expect(entries).toHaveLength(1);
  });

  it('reads the backlog facts again for a backlog change or a merge, and uses the kept ones for a figure change alone', async () => {
    const { push, backlogReads } = setup();
    await push.watch(socketOf('a').socket, { range: 'week', tz: 0 }, VIEW);
    const start = { ...backlogReads };

    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['spentUsd'] }], []);
    expect(backlogReads).toEqual({ ...start, current: start.current + 1 });

    await push.refresh(VIEW, [], [backlogWritten()]);
    expect(backlogReads.reread).toBe(start.reread + 1);

    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['mergeOutcome'] }], []);
    expect(backlogReads.reread).toBe(start.reread + 2);
  });

  it('answers a merge or a new estimate with the part that changed', async () => {
    const { push, usd } = setup();
    const { socket, entries } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);

    usd.week = 5;
    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['mergeOutcome'] }], []);
    usd.week = 6;
    await push.refresh(VIEW, [{ kind: 'run', key: 'run-2', columns: ['eta'] }], []);

    expect(entries.slice(1)).toEqual([
      { range: 'week', part: { changed: { money: { code: 5 } }, removed: [] } },
      { range: 'week', part: { changed: { money: { code: 6 } }, removed: [] } },
    ]);
  });

  it('sends nothing as time passes with no change: no timer answers again', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const { push, answered, figured, backlogReads } = setup();
      const { socket, entries } = socketOf('a');
      await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
      await push.refresh(VIEW, [], []);

      await jest.advanceTimersByTimeAsync(60 * 60_000);
      await backgroundWork.settled();

      expect(entries).toHaveLength(1);
      expect([answered.length, figured.length, backlogReads.reread, backlogReads.current]).toEqual([1, 0, 0, 0]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('replaces the query of a socket that asks again', async () => {
    const { push } = setup();
    const { socket, sent } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    await push.watch(socket, { range: 'all', tz: 0 }, VIEW);

    await push.refresh(VIEW, [runChanged('run-1')], []);

    expect(sent.map(({ range }) => range)).toEqual(['week', 'all']);
  });

  it('forgets a socket on disconnect: it is no longer answered and gets nothing', async () => {
    const { push, usd } = setup();
    const { socket, sent } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);

    push.forget('a');
    usd.week = 9;
    await push.refresh(VIEW, [runChanged('run-1')], []);

    expect(sent).toHaveLength(1);
  });

  it('sends nothing to a socket that left while its first answer was worked out', async () => {
    const { push } = setup();
    const { socket, sent } = socketOf('a');

    const watching = push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    push.forget('a');
    await watching;

    expect(sent).toEqual([]);
  });

  it('logs a pass that failed and answers at the next change', async () => {
    const { push, usd, backlogReads } = setup();
    const { socket, sent } = socketOf('a');
    await push.watch(socket, { range: 'week', tz: 0 }, VIEW);
    usd.week = 9;

    backlogReads.failing = true;
    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['mergeOutcome'] }], []);
    expect(sent).toHaveLength(1);

    backlogReads.failing = false;
    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['mergeOutcome'] }], []);
    expect(sent).toMatchObject([{ money: { code: 2 } }, { money: { code: 9 } }]);
  });
});
