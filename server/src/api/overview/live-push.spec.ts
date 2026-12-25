import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import type { OverviewRange, OverviewView, RunsView } from '../../contract/api';
import type { ViewPart } from '../../contract/views/live';
import { applyViewPart } from '../../contract/views/live-parts';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { backgroundWork } from '../../core/runtime/background-work';
import { onOperationEnd, type OperationReport } from '../../core/runtime/operation';
import { judge } from '../../history/database/query-budget';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { BacklogSummaryReads } from '../../history/backlog/summary-reads';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { UnitReads } from '../../history/kept-figures/units/unit-reads';
import { taskFiguresOn } from '../../pipeline/backlog/queries.spec-helpers';
import type { ReadinessService } from '../../readiness/readiness.service';
import { backlogWritten, runChanged } from '../live.gateway.spec-helpers';
import { RunListRows } from '../run-queries/run-list/rows';
import { seededBoot } from '../runs-boot.spec-helpers';
import { AllTimeFactsService } from './all-time-facts';
import type { OverviewFigures } from './figures/overview-figures';
import { LivePush, type OverviewSocket } from './live-push';
import { OverviewService } from './overview.service';
import {
  NO_BACKLOGS,
  NOW,
  WARSAW,
  keepMerge,
  overviewOn,
  seedMilestone,
  seedRun,
  spend,
} from './overview.spec-helpers';
import type { AllTimeFacts } from './period/facts';
import { BacklogFacts } from './scopes/backlog-facts';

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
  const counted: string[] = [];
  const backlogReads = { reread: 0, held: 0, failing: false };
  const answerOf = (range: OverviewRange) => ({ range, money: { code: usd[range] } }) as unknown as OverviewView;
  const overview = {
    answer: async (_view: RunsView, range: OverviewRange, tz: number) => {
      answered.push(`${range}|${tz}`);
      return answerOf(range);
    },
    sinceOf: (range: OverviewRange, tz: number) => (range === 'all' ? null : `${range}|${tz}`),
    unitsSince: async (since: string) => {
      counted.push(since);
      return {};
    },
    keptUnits: () => ({}),
    figuresOf: async (range: OverviewRange, tz: number) => {
      figured.push(`${range}|${tz}`);
      return { answer: () => answerOf(range) } as unknown as OverviewFigures;
    },
  } as unknown as OverviewService;
  const allTime = { of: async () => FACTS } as unknown as AllTimeFactsService;
  const backlogs = {
    reread: async () => {
      backlogReads.reread += 1;
      return NO_BACKLOGS;
    },
    held: async () => {
      backlogReads.held += 1;
      if (backlogReads.failing) throw new Error('the database is busy');
      return NO_BACKLOGS;
    },
    blockCostsOf: async () => NO_BACKLOGS.costs,
  } as unknown as BacklogFacts;
  const push = new LivePush(overview, allTime, new FakeClock(), backlogs);
  return { push, usd, answered, figured, counted, backlogReads };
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

  it('counts the runs of a range again only when a run ended, moved or went, not for a spend, an estimate or a state', async () => {
    const { push, counted } = setup();
    await push.watch(socketOf('a').socket, { range: 'week', tz: 0 }, VIEW);
    expect(counted).toEqual(['week|0']);

    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['spentUsd', 'activeMs', 'eta'] }], []);
    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['returns'] }], []);
    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['state', 'stateReason'] }], []);
    expect(counted).toEqual(['week|0']);

    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['state', 'mergeOutcome', 'doneAt'] }], []);
    expect(counted).toEqual(['week|0', 'week|0']);

    await push.refresh(VIEW, [{ kind: 'removed', key: 'run-1' }], []);
    expect(counted).toHaveLength(3);
  });

  it('answers a change as one live overview operation, which has no finding', async () => {
    const { push } = setup();
    await push.watch(socketOf('a').socket, { range: 'week', tz: 0 }, VIEW);
    const ended: OperationReport[] = [];
    const stop = onOperationEnd((report) => ended.push(report));
    try {
      await push.refresh(VIEW, [runChanged('run-1')], []);
    } finally {
      stop();
    }
    expect(ended.map((report) => [report.kind, report.name])).toEqual([['live', 'live overview']]);
    expect(judge(ended[0])).toEqual([]);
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

  it('answers from the held backlog facts for each kind of change, and reads them again for none', async () => {
    const { push, backlogReads } = setup();
    await push.watch(socketOf('a').socket, { range: 'week', tz: 0 }, VIEW);
    const start = { ...backlogReads };

    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['spentUsd'] }], []);
    await push.refresh(VIEW, [], [backlogWritten()]);
    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['mergeOutcome'] }], []);

    expect(backlogReads).toEqual({ ...start, held: start.held + 3 });
  });

  it('is watched from the first query until the last socket is forgotten', async () => {
    const { push } = setup();
    expect(push.watched()).toBe(false);

    await push.watch(socketOf('a').socket, { range: 'week', tz: 0 }, VIEW);
    await push.watch(socketOf('b').socket, { range: 'day', tz: 0 }, VIEW);
    push.forget('a');
    expect(push.watched()).toBe(true);

    push.forget('b');
    expect(push.watched()).toBe(false);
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
      expect([answered.length, figured.length, backlogReads.reread, backlogReads.held]).toEqual([1, 0, 0, 0]);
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

describe('LivePush over the held facts of a real app', () => {
  it('answers a run change as a fresh read does, and reads no backlog, milestone, main event, merge or readiness item, and counts no merged run again', async () => {
    const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-live-push-')));
    const rows = app.get(RunListRows);
    try {
      const data = app.get(DataSource);
      const { backlogId, milestoneId } = await seedMilestone(app);
      const task = (slug: string, position: number) => ({ backlogId, milestoneId, slug, position });
      const solo = await seedRun(data, {
        key: 'solo',
        createdAt: '2026-11-08T09:00:00.000Z',
        mergedAt: '2026-11-10T08:15:00.000Z',
        keepLater: true,
        task: task('solo', 1),
      });
      await spend(app, solo, 2, '2026-11-10T08:00:00.000Z');
      await keepMerge(data, solo);
      const live = await seedRun(data, { key: 'live', createdAt: '2026-11-10T09:00:00.000Z', task: task('live', 2) });
      const clock = new FakeClock(NOW);
      const readiness = { fails: false };
      const report = {
        report: async () => {
          if (readiness.fails) throw new Error('the readiness report was read');
          return { items: [], changedAt: null };
        },
      } as unknown as ReadinessService;
      const facts = new BacklogFacts(
        app.get(BacklogRepository),
        app.get(BacklogSummaryReads),
        taskFiguresOn(app, clock),
        report,
        app.get(FigureReads),
        app.get(UnitReads),
      );
      const overview = new OverviewService(
        clock,
        app.get(FigureReads),
        app.get(UnitReads),
        new AllTimeFactsService(app.get(FigureReads)),
        facts,
      );
      const push = new LivePush(overview, new AllTimeFactsService(app.get(FigureReads)), clock, facts);
      const { view } = await rows.read();
      const { socket, sent } = socketOf('a');
      await push.watch(socket, { range: 'all', tz: WARSAW }, view);

      await spend(app, live, 3, '2026-11-10T09:30:00.000Z');
      const fresh = await overviewOn(app).answer(view, 'all', WARSAW);
      const repository = app.get(BacklogRepository);
      const backlogs = repository as unknown as Record<string, () => Promise<never>>;
      for (const name of [
        'listBacklogs',
        'findBacklog',
        'allMilestones',
        'milestones',
        'latestMainEvents',
        'lastMerges',
      ]) {
        backlogs[name] = () => Promise.reject(new Error(`${name} was read`));
      }
      // The spend of a running run moves no merged run: the merged runs are not counted again.
      app.get(UnitReads).of = () => Promise.reject(new Error('the merged runs were counted again'));
      readiness.fails = true;
      const change = { kind: 'run' as const, key: 'live', columns: ['spentUsd'] };
      await facts.apply([change], []);
      await push.refresh(view, [change], []);

      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual(fresh);
    } finally {
      await rows.onModuleDestroy();
      await app.close();
    }
  });
});
