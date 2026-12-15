import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { FactsRepository } from '../../history/stats/facts.repository';
import { BacklogSummaryReads } from '../../history/backlog/summary-reads';
import { RunListRows } from '../run-queries/run-list-rows';
import { seededBoot } from '../runs-boot.spec-helpers';
import { AllTimeFactsService } from '../overview/all-time-facts';
import {
  NOW,
  backlogFactsOn,
  overviewOn,
  plannedSeed,
  seedMilestone,
  seedMilestoneOf,
  seedRun,
} from '../overview/overview.spec-helpers';
import { BacklogFiguresController } from './backlog-figures.controller';
import { BacklogFiguresService } from './backlog-figures.service';

type App = Awaited<ReturnType<typeof seededBoot>>;

async function withApp(body: (app: App) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-backlog-figures-')));
  try {
    await body(app);
  } finally {
    await app.close();
  }
}

/**
 * `shop`: M1 active with a merged, a running, a blocked and a planned task, M2 proposed with a planned task. `idle`: M1
 * active with no task. `blog`: M1 accepted.
 */
async function seedBacklogs(app: App): Promise<void> {
  const data = app.get(DataSource);
  const shop = await seedMilestone(app, { name: 'shop' });
  const proposed = await seedMilestoneOf(app, shop.backlogId, 2, 'proposed');
  const task = (milestoneId: number, slug: string, position: number) => ({
    backlogId: shop.backlogId,
    milestoneId,
    slug,
    position,
  });
  const at = '2026-11-08T09:00:00.000Z';
  await seedRun(data, {
    key: 'merged',
    createdAt: at,
    mergedAt: '2026-11-10T08:00:00.000Z',
    task: task(shop.milestoneId, 'merged', 1),
  });
  await seedRun(data, { key: 'live', createdAt: at, task: task(shop.milestoneId, 'live', 2) });
  await seedRun(data, { key: 'stuck', createdAt: at, state: 'failed', task: task(shop.milestoneId, 'stuck', 3) });
  await seedRun(data, { ...plannedSeed({ key: 'later', createdAt: at }), task: task(shop.milestoneId, 'later', 4) });
  await seedRun(data, { ...plannedSeed({ key: 'idea', createdAt: at }), task: task(proposed, 'idea', 1) });
  await seedMilestone(app, { name: 'idle' });
  const blog = await app.get(BacklogRepository).saveBacklog({
    name: 'blog',
    owner: 'ada',
    repositories: ['repo'],
    mergeMode: 'green',
    paused: false,
    createdAt: '2026-11-01T00:00:00.000Z',
  });
  await seedMilestoneOf(app, blog.id as number, 1, 'accepted');
}

function serviceOn(app: App): BacklogFiguresService {
  const clock = new FakeClock(NOW);
  const overview = overviewOn(app);
  return new BacklogFiguresService(
    clock,
    app.get(RunListRows),
    overview,
    new AllTimeFactsService(app.get(FactsRepository), app.get(RunRepository)),
    backlogFactsOn(app, clock),
    app.get(BacklogSummaryReads),
  );
}

describe('BacklogFiguresService', () => {
  it('gives each backlog its group, the Overview scope, the proposed blocks, the blocked count and the change time', () =>
    withApp(async (app) => {
      await seedBacklogs(app);
      const rows = app.get(RunListRows);
      try {
        const view = await serviceOn(app).read(0);
        const overview = await overviewOn(app).answer((await rows.read()).view, 'all', 0);
        const [shop, idle, blog] = view.backlogs;

        expect(view.backlogs.map(({ backlog, group, shown }) => [backlog, group, shown])).toEqual([
          ['shop', 'working', 1],
          ['idle', 'not-started', 1],
          ['blog', 'done', 1],
        ]);
        for (const figures of view.backlogs) {
          expect(figures.scope).toEqual(overview.scopes.find(({ backlog }) => backlog === figures.backlog));
        }
        expect(view.all).toEqual(overview.scopes.find(({ backlog }) => backlog === null));
        expect(shop.active).toMatchObject({ backlog: 'shop', merged: 1, running: 1, blocked: 1, total: 4 });
        expect(shop.proposed.map(({ number, status, block }) => [number, status, block.tasks.total])).toEqual([
          [2, 'proposed', 1],
        ]);
        expect(shop.scope.milestones.map(({ number }) => number)).toEqual([1]);
        expect(idle.active).toBeNull();
        expect(blog.active).toBeNull();
        expect(blog.proposed).toEqual([]);
        expect(shop.changedAt).toEqual(expect.stringMatching(/^\d{4}-\d\d-\d\dT/));
        expect([...(await app.get(BacklogSummaryReads).changedAt()).values()]).toContain(shop.changedAt);
      } finally {
        rows.onModuleDestroy();
      }
    }));

  it('answers the route and refuses a bad time zone', () =>
    withApp(async (app) => {
      await seedBacklogs(app);
      const rows = app.get(RunListRows);
      try {
        const controller = new BacklogFiguresController(serviceOn(app));
        expect((await controller.answer('0')).backlogs).toHaveLength(3);
        await expect(controller.answer('abc')).rejects.toBeInstanceOf(BadRequestException);
      } finally {
        rows.onModuleDestroy();
      }
    }));
});
