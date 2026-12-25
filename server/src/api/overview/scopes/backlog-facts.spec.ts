import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { seedTurnCall } from '../../../history/agent-calls/agent-call.spec-helpers';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { BacklogSummaryReads } from '../../../history/backlog/summary-reads';
import { FigureReads } from '../../../history/kept-figures/figure-reads';
import { UnitReads } from '../../../history/kept-figures/units/unit-reads';
import { emptyChange } from '../../../live/change';
import { taskFiguresOn } from '../../../pipeline/backlog/queries.spec-helpers';
import type { ReadinessService } from '../../../readiness/readiness.service';
import { seededBoot } from '../../runs-boot.spec-helpers';
import { meterDatabase } from '../../database-meter.spec-helpers';
import { NOW, backlogFactsOn, seedMilestone, seedRun, seedTurn, spend } from '../overview.spec-helpers';
import { BacklogFacts } from './backlog-facts';

type App = Awaited<ReturnType<typeof seededBoot>>;

async function withApp(body: (app: App) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-backlog-facts-')));
  try {
    await body(app);
  } finally {
    await app.close();
  }
}

/** Facts over the app whose readiness report is the one the spec holds: it moves when the spec sets `changedAt`. */
function factsOver(app: App, report: { changedAt: string | null }): BacklogFacts {
  const readiness = { report: async () => ({ items: [], changedAt: report.changedAt }) } as unknown as ReadinessService;
  return new BacklogFacts(
    app.get(BacklogRepository),
    app.get(BacklogSummaryReads),
    taskFiguresOn(app, new FakeClock(NOW)),
    readiness,
    app.get(FigureReads),
    app.get(UnitReads),
  );
}

describe('BacklogFacts', () => {
  it('keeps its read: the second held gives the kept facts and reads no statement', () =>
    withApp(async (app) => {
      await seedMilestone(app);
      const meter = meterDatabase(app.get(DataSource));
      const facts = backlogFactsOn(app, new FakeClock(NOW));

      const first = await meter.measure(() => facts.held());
      const second = await meter.measure(() => facts.held());

      expect(first.statements).toBeGreaterThan(0);
      expect(second.statements).toBe(0);
      expect(second.result).toBe(first.result);
    }));

  it("holds each milestone's kept cost and the task rows of every backlog", () =>
    withApp(async (app) => {
      const { backlogId, milestoneId } = await seedMilestone(app);
      const blog = await seedMilestone(app, { name: 'blog' });
      const run = await seedRun(app.get(DataSource), {
        key: 'run-1',
        createdAt: '2026-11-09T08:00:00.000Z',
        task: { backlogId, milestoneId, slug: 'one', position: 1 },
      });
      await seedRun(app.get(DataSource), {
        key: 'run-2',
        createdAt: '2026-11-09T08:00:00.000Z',
        task: { ...blog, slug: 'two', position: 1 },
      });
      await spend(app, run, 1.5, '2026-11-10T08:00:00.000Z');
      await seedTurn(app, { backlogId, milestoneId, usd: 0, finishedAt: '2026-11-10T09:00:00.000Z' });
      await seedTurnCall(app.get(AgentCallRepository), { turnKey: 'turn-2026-11-10T09:00:00.000Z', usd: 0.25 });
      const facts = backlogFactsOn(app, new FakeClock(NOW));

      const read = await facts.reread();

      expect(read.costs.get(milestoneId)).toEqual({ usd: 1.75, tasksUsd: 1.5, plannerUsd: 0.25 });
      expect(read.tasks.map(({ key }) => key)).toEqual(['run-1', 'run-2']);
    }));

  it('reads again on reread, and held then gives the new read', () =>
    withApp(async (app) => {
      const facts = backlogFactsOn(app, new FakeClock(NOW));
      expect((await facts.held()).backlogs).toHaveLength(0);
      await seedMilestone(app);
      expect((await facts.held()).backlogs).toHaveLength(0);

      const reread = await facts.reread();

      expect(reread.backlogs).toHaveLength(1);
      expect((await facts.held()).backlogs).toBe(reread.backlogs);
    }));

  it('reads again after a first read that failed', () =>
    withApp(async (app) => {
      const backlogs = app.get(BacklogRepository);
      const facts = backlogFactsOn(app, new FakeClock(NOW));
      const list = backlogs.listBacklogs.bind(backlogs);
      backlogs.listBacklogs = () => Promise.reject(new Error('database busy'));
      await expect(facts.held()).rejects.toThrow('database busy');

      backlogs.listBacklogs = list;

      await expect(facts.held()).resolves.toMatchObject({ backlogs: [] });
    }));

  it('keeps the earlier read when a reread fails', () =>
    withApp(async (app) => {
      const backlogs = app.get(BacklogRepository);
      const facts = backlogFactsOn(app, new FakeClock(NOW));
      const earlier = await facts.held();
      backlogs.listBacklogs = () => Promise.reject(new Error('database busy'));

      await expect(facts.reread()).rejects.toThrow('database busy');

      expect(await facts.held()).toBe(earlier);
    }));

  it("holds what the database counted over the milestones' runs, and the tasks it left out of the rows", () =>
    withApp(async (app) => {
      const { backlogId, milestoneId } = await seedMilestone(app);
      const task = await seedRun(app.get(DataSource), {
        key: 'one',
        createdAt: '2026-11-09T08:00:00.000Z',
        task: { backlogId, milestoneId, slug: 'one', position: 1 },
      });
      await seedRun(app.get(DataSource), { key: 'one-part', createdAt: '2026-11-09T08:00:00.000Z', parent: task.id });
      const facts = backlogFactsOn(app, new FakeClock(NOW));

      const read = await facts.reread();

      expect(read.milestoneFigures).toEqual([
        expect.objectContaining({ milestoneId, shape: { epics: 1, subtasks: 1 } }),
      ]);
      // What the database counts over a range that holds every run is what the totals and the shape hold.
      expect(read.milestoneFigures).toEqual((await app.get(UnitReads).of('1970-01-01T00:00:00.000Z')).milestones);
    }));

  it('reads a whole read when apply has nothing held', () =>
    withApp(async (app) => {
      await seedMilestone(app);
      const facts = backlogFactsOn(app, new FakeClock(NOW));

      const applied = await facts.apply([], []);

      expect(applied.backlogs).toHaveLength(1);
      expect(await facts.held()).toBe(applied);
    }));

  it('reads whole after an apply that failed, and holds what was written meanwhile', () =>
    withApp(async (app) => {
      await seedMilestone(app);
      const backlogs = app.get(BacklogRepository);
      const facts = backlogFactsOn(app, new FakeClock(NOW));
      await facts.reread();
      const find = backlogs.findBacklog.bind(backlogs);
      backlogs.findBacklog = () => Promise.reject(new Error('database busy'));

      await expect(facts.apply([], [{ ...emptyChange('shop'), own: true }])).rejects.toThrow('database busy');

      backlogs.findBacklog = find;
      await seedMilestone(app, { name: 'blog' });
      expect((await facts.held()).backlogs.map(({ name }) => name)).toEqual(['shop', 'blog']);
    }));

  describe('the readiness rebuild', () => {
    it('is no change while nothing is held', () =>
      withApp(async (app) => {
        const report = { changedAt: '2026-11-10T08:00:00.000Z' };
        const facts = factsOver(app, report);

        await expect(facts.readinessChanges()).resolves.toEqual([]);
      }));

    it('is no change while the report is the one the held read has', () =>
      withApp(async (app) => {
        const report = { changedAt: '2026-11-10T08:00:00.000Z' };
        const facts = factsOver(app, report);
        await facts.reread();

        await expect(facts.readinessChanges()).resolves.toEqual([]);
      }));

    it('names the items once after the report was built again', () =>
      withApp(async (app) => {
        const report = { changedAt: '2026-11-10T08:00:00.000Z' };
        const facts = factsOver(app, report);
        await facts.reread();
        report.changedAt = '2026-11-10T08:05:00.000Z';

        await expect(facts.readinessChanges()).resolves.toEqual([{ kind: 'items', ids: [] }]);
        await expect(facts.readinessChanges()).resolves.toEqual([]);
      }));
  });
});

describe('BacklogFacts over one queue', () => {
  /** What the database holds, as far as the facts read it: the milestones that have runs. */
  function factsOverRuns(database: { milestones: number[] }, gate: Promise<void>): BacklogFacts {
    const shop = { id: 1, name: 'shop', repositories: [], changedAt: '2026-11-10T08:00:00.000Z' };
    const backlogs = {
      listBacklogs: async () => [shop],
      allMilestones: async () =>
        database.milestones.map((id) => ({ id, backlogId: 1, number: id, title: 'm', goal: '', status: 'active' })),
      latestMainEvents: async () => [],
      lastMerges: async () => [],
      // The change of a backlog's own record reads it here, where the spec holds an apply.
      findBacklog: async () => {
        await gate;
        return shop;
      },
    } as unknown as BacklogRepository;
    const reads = { taskRows: async () => [] } as unknown as BacklogSummaryReads;
    const figures = { timeLeftOf: () => new Map() } as unknown as ConstructorParameters<typeof BacklogFacts>[2];
    const readiness = { report: async () => ({ items: [], changedAt: null }) } as unknown as ReadinessService;
    const unitReads = { of: async () => ({ milestones: [], settled: [], sentBack: new Map(), shapes: new Map() }) };
    const figureReads = { totals: async () => [] } as unknown as FigureReads;
    return new BacklogFacts(backlogs, reads, figures, readiness, figureReads, unitReads as unknown as UnitReads);
  }

  it('follows an apply that is running with a whole read that ends meanwhile, so the read is not overwritten', async () => {
    jest.useFakeTimers();
    try {
      const database = { milestones: [1] };
      let release: () => void = () => undefined;
      const facts = factsOverRuns(database, new Promise<void>((resolve) => (release = resolve)));
      await facts.reread();
      database.milestones = [1, 2];

      const applied = facts.apply([], [{ ...emptyChange('shop'), own: true }]);
      const reread = facts.reread();
      await jest.advanceTimersByTimeAsync(0);
      release();
      await Promise.all([applied, reread]);

      expect((await facts.held()).milestoneFigures.map(({ milestoneId }) => milestoneId)).toEqual([1, 2]);
    } finally {
      jest.useRealTimers();
    }
  });
});
