import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import type { OverviewView, RunsView } from '../../contract/api';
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
import { BacklogFacts } from './scopes/backlog-facts';

const VIEW = { runs: [] } as unknown as RunsView;

/** An answer of the mock service: its `marker` is the figure a test changes to see a part sent. */
type Marked = OverviewView & { marker: number };

/**
 * The collaborators of the push: an Overview service whose answer carries the marker its time zone was given and which
 * records what it was asked, and backlog facts that count their reads.
 */
function setup() {
  const markers = new Map<number, number>([[0, 1]]);
  const answered: string[] = [];
  const figured: string[] = [];
  const backlogReads = { reread: 0, held: 0, failing: false };
  const answerOf = (tz: number): Marked => ({ scopes: [], marker: markers.get(tz) ?? 2 });
  const overview = {
    answer: async (_view: RunsView, tz: number) => {
      answered.push(`${tz}`);
      return answerOf(tz);
    },
    figuresOf: async (tz: number) => {
      figured.push(`${tz}`);
      return { answer: () => answerOf(tz) } as unknown as OverviewFigures;
    },
  } as unknown as OverviewService;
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
  } as unknown as BacklogFacts;
  const push = new LivePush(overview, new FakeClock(), backlogs);
  return { push, markers, answered, figured, backlogReads };
}

function socketOf(id: string) {
  const sent: Marked[] = [];
  const entries: Array<{ part: ViewPart<OverviewView> }> = [];
  let shown: OverviewView | null = null;
  // `sent` is what the page shows after each message: the parts applied to what it held.
  const socket: OverviewSocket = {
    id,
    emit: (_event, entry) => {
      entries.push(entry);
      shown = applyViewPart(shown, entry.part);
      sent.push(shown as Marked);
    },
  };
  return { socket, sent, entries };
}

describe('LivePush', () => {
  it('sends a socket its answer at once, as the whole view in a part', async () => {
    const { push, answered } = setup();
    const { socket, entries } = socketOf('a');

    await push.watch(socket, { tz: 0 }, VIEW);

    expect(entries).toEqual([{ part: { view: expect.objectContaining({ marker: 1 }) } }]);
    expect(answered).toEqual(['0']);
  });

  it('answers each distinct query once for a change that moves a figure, and sends each socket only what changed', async () => {
    const { push, markers, figured } = setup();
    const first = socketOf('a');
    const second = socketOf('b');
    const other = socketOf('c');
    await push.watch(first.socket, { tz: -60 }, VIEW);
    await push.watch(second.socket, { tz: -60 }, VIEW);
    await push.watch(other.socket, { tz: 0 }, VIEW);

    await push.refresh(VIEW, [runChanged('run-1')], []);
    expect(figured.sort()).toEqual(['-60', '0']);
    expect([first.sent.length, second.sent.length, other.sent.length]).toEqual([1, 1, 1]);

    markers.set(-60, 9);
    await push.refresh(VIEW, [runChanged('run-1')], []);
    expect(first.entries.at(-1)).toEqual({ part: { changed: { marker: 9 }, removed: [] } });
    expect(second.sent).toMatchObject([{ marker: 2 }, { marker: 9 }]);
    expect(other.sent).toHaveLength(1);
  });

  it('answers a change as one live overview operation, which has no finding', async () => {
    const { push } = setup();
    await push.watch(socketOf('a').socket, { tz: 0 }, VIEW);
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
    await push.watch(socket, { tz: 0 }, VIEW);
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
    await push.watch(socketOf('a').socket, { tz: 0 }, VIEW);
    const start = { ...backlogReads };

    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['spentUsd'] }], []);
    await push.refresh(VIEW, [], [backlogWritten()]);
    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['mergeOutcome'] }], []);

    expect(backlogReads).toEqual({ ...start, held: start.held + 3 });
  });

  it('is watched from the first query until the last socket is forgotten', async () => {
    const { push } = setup();
    expect(push.watched()).toBe(false);

    await push.watch(socketOf('a').socket, { tz: 0 }, VIEW);
    await push.watch(socketOf('b').socket, { tz: -60 }, VIEW);
    push.forget('a');
    expect(push.watched()).toBe(true);

    push.forget('b');
    expect(push.watched()).toBe(false);
  });

  it('answers a merge or a new estimate with the part that changed', async () => {
    const { push, markers } = setup();
    const { socket, entries } = socketOf('a');
    await push.watch(socket, { tz: 0 }, VIEW);

    markers.set(0, 5);
    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['mergeOutcome'] }], []);
    markers.set(0, 6);
    await push.refresh(VIEW, [{ kind: 'run', key: 'run-2', columns: ['eta'] }], []);

    expect(entries.slice(1)).toEqual([
      { part: { changed: { marker: 5 }, removed: [] } },
      { part: { changed: { marker: 6 }, removed: [] } },
    ]);
  });

  it('sends nothing as time passes with no change: no timer answers again', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const { push, answered, figured, backlogReads } = setup();
      const { socket, entries } = socketOf('a');
      await push.watch(socket, { tz: 0 }, VIEW);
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
    await push.watch(socket, { tz: 0 }, VIEW);
    await push.watch(socket, { tz: -60 }, VIEW);

    await push.refresh(VIEW, [runChanged('run-1')], []);

    expect(sent.map(({ marker }) => marker)).toEqual([1, 2]);
  });

  it('forgets a socket on disconnect: it is no longer answered and gets nothing', async () => {
    const { push, markers } = setup();
    const { socket, sent } = socketOf('a');
    await push.watch(socket, { tz: 0 }, VIEW);

    push.forget('a');
    markers.set(0, 9);
    await push.refresh(VIEW, [runChanged('run-1')], []);

    expect(sent).toHaveLength(1);
  });

  it('sends nothing to a socket that left while its first answer was worked out', async () => {
    const { push } = setup();
    const { socket, sent } = socketOf('a');

    const watching = push.watch(socket, { tz: 0 }, VIEW);
    push.forget('a');
    await watching;

    expect(sent).toEqual([]);
  });

  it('logs a pass that failed and answers at the next change', async () => {
    const { push, markers, backlogReads } = setup();
    const { socket, sent } = socketOf('a');
    await push.watch(socket, { tz: 0 }, VIEW);
    markers.set(0, 9);

    backlogReads.failing = true;
    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['mergeOutcome'] }], []);
    expect(sent).toHaveLength(1);

    backlogReads.failing = false;
    await push.refresh(VIEW, [{ kind: 'run', key: 'run-1', columns: ['mergeOutcome'] }], []);
    expect(sent).toMatchObject([{ marker: 1 }, { marker: 9 }]);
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
      const overview = new OverviewService(clock, app.get(FigureReads), facts);
      const push = new LivePush(overview, clock, facts);
      const { view } = await rows.read();
      const { socket, sent } = socketOf('a');
      await push.watch(socket, { tz: WARSAW }, view);

      await spend(app, live, 3, '2026-11-10T09:30:00.000Z');
      const fresh = await overviewOn(app).answer(view, WARSAW);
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
