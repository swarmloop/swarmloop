import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { seedTurnCall } from '../../../history/agent-calls/agent-call.spec-helpers';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { FigureReads } from '../../../history/kept-figures/figure-reads';
import { emptyChange } from '../../../live/change';
import { seededBoot } from '../../runs-boot.spec-helpers';
import { meterDatabase } from '../../database-meter.spec-helpers';
import { NOW, backlogFactsOn, seedMilestone, seedRun, seedTurn, spend } from '../overview.spec-helpers';

type App = Awaited<ReturnType<typeof seededBoot>>;

async function withApp(body: (app: App) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-backlog-facts-')));
  try {
    await body(app);
  } finally {
    await app.close();
  }
}

describe('BacklogFacts', () => {
  it('keeps its read: the second current reads only the kept totals and the task rows and gives the kept facts', () =>
    withApp(async (app) => {
      await seedMilestone(app);
      const meter = meterDatabase(app.get(DataSource));
      const facts = backlogFactsOn(app, new FakeClock(NOW));

      const first = await meter.measure(() => facts.current());
      const second = await meter.measure(() => facts.current());

      expect(first.statements).toBeGreaterThan(0);
      expect(second.statements).toBe(2);
      expect(second.result).toEqual(first.result);
      expect(second.result.backlogs).toBe(first.result.backlogs);
    }));

  it("holds each milestone's kept cost, and current gives the cost a paid call has added since the read", () =>
    withApp(async (app) => {
      const { backlogId, milestoneId } = await seedMilestone(app);
      const run = await seedRun(app.get(DataSource), {
        key: 'run-1',
        createdAt: '2026-11-09T08:00:00.000Z',
        task: { backlogId, milestoneId, slug: 'one', position: 1 },
      });
      await spend(app, run, 1.5, '2026-11-10T08:00:00.000Z');
      await seedTurn(app, { backlogId, milestoneId, usd: 0, finishedAt: '2026-11-10T09:00:00.000Z' });
      await seedTurnCall(app.get(AgentCallRepository), { turnKey: 'turn-2026-11-10T09:00:00.000Z', usd: 0.25 });
      const facts = backlogFactsOn(app, new FakeClock(NOW));

      const read = await facts.reread();
      await spend(app, run, 1, '2026-11-10T10:00:00.000Z');
      const current = await facts.current();

      expect(read.costs.get(milestoneId)).toEqual({ usd: 1.75, tasksUsd: 1.5, plannerUsd: 0.25 });
      expect(current.costs.get(milestoneId)).toEqual({ usd: 2.75, tasksUsd: 2.5, plannerUsd: 0.25 });
    }));

  it('gives the task rows read again by current, and the task rows of some backlogs only by readOf, which keeps nothing', () =>
    withApp(async (app) => {
      const shop = await seedMilestone(app);
      const blog = await seedMilestone(app, { name: 'blog' });
      const task = (backlog: { backlogId: number; milestoneId: number }, slug: string) => ({
        ...backlog,
        slug,
        position: 1,
      });
      await seedRun(app.get(DataSource), { key: 'a', createdAt: '2026-11-09T08:00:00.000Z', task: task(shop, 'a') });
      await seedRun(app.get(DataSource), { key: 'b', createdAt: '2026-11-09T08:00:00.000Z', task: task(blog, 'b') });
      const facts = backlogFactsOn(app, new FakeClock(NOW));
      const read = await facts.reread();
      await seedRun(app.get(DataSource), { key: 'c', createdAt: '2026-11-09T08:00:00.000Z', task: task(shop, 'c') });

      const only = await facts.readOf([blog.backlogId]);
      const current = await facts.current();

      expect(read.tasks.map(({ key }) => key)).toEqual(['a', 'b']);
      expect(only.tasks.map(({ key }) => key)).toEqual(['b']);
      expect(only.backlogs.map(({ name }) => name)).toEqual(['blog']);
      expect(only.milestones.map(({ backlogId }) => backlogId)).toEqual([blog.backlogId]);
      // `readOf` kept nothing, and `current` reads the task rows again.
      expect(current.tasks.map(({ key }) => key)).toEqual(['a', 'b', 'c']);
      expect(current.backlogs).toBe(read.backlogs);
    }));

  it('reads again on reread, and current then gives the new read', () =>
    withApp(async (app) => {
      const facts = backlogFactsOn(app, new FakeClock(NOW));
      expect((await facts.current()).backlogs).toHaveLength(0);
      await seedMilestone(app);
      expect((await facts.current()).backlogs).toHaveLength(0);

      const reread = await facts.reread();

      expect(reread.backlogs).toHaveLength(1);
      expect((await facts.current()).backlogs).toBe(reread.backlogs);
    }));

  it('reads again after a first read that failed', () =>
    withApp(async (app) => {
      const backlogs = app.get(BacklogRepository);
      const facts = backlogFactsOn(app, new FakeClock(NOW));
      const list = backlogs.listBacklogs.bind(backlogs);
      backlogs.listBacklogs = () => Promise.reject(new Error('database busy'));
      await expect(facts.current()).rejects.toThrow('database busy');

      backlogs.listBacklogs = list;

      await expect(facts.current()).resolves.toMatchObject({ backlogs: [] });
    }));

  it('keeps the earlier read when a reread fails', () =>
    withApp(async (app) => {
      const backlogs = app.get(BacklogRepository);
      const facts = backlogFactsOn(app, new FakeClock(NOW));
      const earlier = await facts.current();
      backlogs.listBacklogs = () => Promise.reject(new Error('database busy'));

      await expect(facts.reread()).rejects.toThrow('database busy');

      expect(await facts.current()).toEqual(earlier);
    }));

  it("holds every run's figure row, the parts of a task's run included", () =>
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

      expect(read.runs.map(({ key }) => key)).toEqual(['one', 'one-part']);
      expect(read.runs).toEqual(await app.get(FigureReads).runRows(null));
    }));

  it('reads a whole read when apply has nothing held', () =>
    withApp(async (app) => {
      await seedMilestone(app);
      const facts = backlogFactsOn(app, new FakeClock(NOW));

      const applied = await facts.apply([], []);

      expect(applied.backlogs).toHaveLength(1);
      expect(await facts.current()).toEqual(applied);
    }));

  it('keeps the earlier held facts when an apply fails', () =>
    withApp(async (app) => {
      const backlogs = app.get(BacklogRepository);
      const facts = backlogFactsOn(app, new FakeClock(NOW));
      const earlier = await facts.reread();
      backlogs.findBacklog = () => Promise.reject(new Error('database busy'));

      await expect(facts.apply([], [{ ...emptyChange('shop'), own: true }])).rejects.toThrow('database busy');

      expect(await facts.current()).toEqual(earlier);
    }));
});
