import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AddressInfo } from 'net';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { RunEntity } from '../../history/entities';
import { meterDatabase } from '../database-meter.spec-helpers';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { noWatches, backlogWritten, runChanged } from '../live.gateway.spec-helpers';
import type { LiveWatches } from '../../live/watch-registry';
import { RunListRows } from '../run-queries/run-list/rows';
import { seededBoot } from '../runs-boot.spec-helpers';
import { MAX_TZ_OFFSET } from '../stats/stats';
import {
  NOW,
  backlogFactsOn,
  overviewOn,
  plannedSeed,
  seedMilestone,
  seedMilestoneOf,
  seedRun,
  sendBack,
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
  const merged = await seedRun(data, {
    key: 'merged',
    createdAt: at,
    mergedAt: '2026-11-10T08:00:00.000Z',
    task: task(shop.milestoneId, 'merged', 1),
  });
  const live = await seedRun(data, { key: 'live', createdAt: at, task: task(shop.milestoneId, 'live', 2) });
  // Returns of every kind, a failed required check among them recorded under implement, as an older build wrote it.
  await sendBack(app, merged, 'review', '2026-11-09T08:00:00.000Z', 'review_code');
  await sendBack(app, merged, 'implement', '2026-11-09T09:00:00.000Z', 'required checks failed');
  await sendBack(app, live, 'pipeline', '2026-11-09T10:00:00.000Z');
  await sendBack(app, live, 'implement', '2026-11-09T11:00:00.000Z', 'another reason');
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

function serviceOn(app: App, watches?: LiveWatches): BacklogFiguresService {
  const clock = new FakeClock(NOW);
  const overview = overviewOn(app);
  return new BacklogFiguresService(
    clock,
    app.get(RunListRows),
    overview,
    backlogFactsOn(app, clock),
    app.get(FigureReads),
    app.get(BacklogRepository),
    watches,
  );
}

describe('BacklogFiguresService', () => {
  it('gives each backlog its group, the Overview scope, the proposed blocks, the blocked count and the change time', () =>
    withApp(async (app) => {
      await seedBacklogs(app);
      const rows = app.get(RunListRows);
      try {
        const view = await serviceOn(app).read();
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
        expect(shop.scope.milestones[0].block.sentBack).toEqual({ review: 1, checks: 1, pipeline: 1, total: 3 });
        expect(idle.active).toBeNull();
        expect(blog.active).toBeNull();
        expect(blog.proposed).toEqual([]);
        expect(shop.changedAt).toEqual(expect.stringMatching(/^\d{4}-\d\d-\d\dT/));
        expect((await app.get(BacklogRepository).findBacklog('shop'))?.changedAt).toEqual(shop.changedAt);
      } finally {
        rows.onModuleDestroy();
      }
    }));

  it('reads no quarter row, for the first read or a later one, and gives the same figures as the Overview of all time', () =>
    withApp(async (app) => {
      await seedBacklogs(app);
      const rows = app.get(RunListRows);
      const watches = noWatches();
      const service = serviceOn(app, watches);
      const received: Array<{ part: { view?: unknown; changed?: Record<string, unknown> } }> = [];
      watches.connect({ id: 'socket-1', login: null, emit: (_event, payload) => received.push(payload as never) });
      try {
        const meter = meterDatabase(app.get(DataSource));
        const quarters = (sources: string[]) => sources.filter((source) => /\bfigure_quarters\b/.test(source));

        const first = await meter.measure(() => watches.watch('socket-1', 'figures', { tz: 0 }));
        const live = await app.get(DataSource).getRepository(RunEntity).findOneByOrFail({ key: 'live' });
        await sendBack(app, live, 'review', '2026-11-10T08:00:00.000Z', 'review_code');
        const later = await meter.measure(() => watches.onBatch([runChanged('live')], []));
        const whole = await meter.measure(() => service.read());

        expect(received).toHaveLength(2);
        expect(quarters(first.sources)).toEqual([]);
        expect(quarters(later.sources)).toEqual([]);
        expect(quarters(whole.sources)).toEqual([]);
        const overview = await overviewOn(app).answer((await rows.read()).view, 'all', 0);
        expect(whole.result.all).toEqual(overview.scopes.find(({ backlog }) => backlog === null));
        for (const figures of whole.result.backlogs) {
          expect(figures.scope).toEqual(overview.scopes.find(({ backlog }) => backlog === figures.backlog));
        }
        expect(whole.result.backlogs[0].scope.milestones[0].block.sentBack).toEqual({
          review: 2,
          checks: 1,
          pipeline: 1,
          total: 4,
        });
      } finally {
        rows.onModuleDestroy();
      }
    }));

  it('answers the route through the input door', () =>
    withApp(async (app) => {
      await seedBacklogs(app);
      const rows = app.get(RunListRows);
      const module = await Test.createTestingModule({
        controllers: [BacklogFiguresController],
        providers: [{ provide: BacklogFiguresService, useValue: serviceOn(app) }],
      }).compile();
      const nest = module.createNestApplication({ logger: false });
      try {
        await nest.listen(0, '127.0.0.1');
        const port = (nest.getHttpServer().address() as AddressInfo).port;
        const get = async (query: string) => {
          const answer = await fetch(`http://127.0.0.1:${port}/backlog-figures${query}`);
          return { status: answer.status, body: (await answer.json()) as { backlogs?: unknown[] } };
        };

        const valid = await get('?tz=0');
        expect(valid.status).toBe(200);
        expect(valid.body.backlogs).toHaveLength(3);
        expect((await get('?tz=abc')).status).toBe(400);
        expect((await get(`?tz=${MAX_TZ_OFFSET + 1}`)).status).toBe(400);
        expect((await get('?tz=0&range=day')).status).toBe(400);
      } finally {
        await nest.close();
        rows.onModuleDestroy();
      }
    }));

  it('sends a `figures` watcher the whole view, then only the changed keys after a run or backlog change', () =>
    withApp(async (app) => {
      await seedBacklogs(app);
      const rows = app.get(RunListRows);
      const watches = noWatches();
      serviceOn(app, watches);
      const received: Array<{
        tz: number;
        part: { view?: { backlogs: unknown[] }; changed?: Record<string, unknown> };
      }> = [];
      watches.connect({ id: 'socket-1', login: null, emit: (_event, payload) => received.push(payload as never) });
      try {
        await watches.watch('socket-1', 'figures', { tz: 0 });
        expect(received).toHaveLength(1);
        expect(received[0].tz).toBe(0);
        expect(received[0].part.view?.backlogs).toHaveLength(3);

        await watches.onBatch([runChanged('live')], []);
        await watches.onBatch([], [backlogWritten('shop')]);
        await watches.onBatch([], []);
        expect(received).toHaveLength(1);

        await app.get(BacklogRepository).saveBacklog({
          name: 'news',
          owner: 'ada',
          repositories: ['repo'],
          mergeMode: 'green',
          paused: false,
          createdAt: '2026-11-02T00:00:00.000Z',
        });
        await watches.onBatch([runChanged('live')], []);
        expect(received).toHaveLength(2);
        expect(received[1].part.view).toBeUndefined();
        expect(Object.keys(received[1].part.changed ?? {})).toContain('backlogs');

        await app.get(BacklogRepository).saveBacklog({
          name: 'later',
          owner: 'ada',
          repositories: ['repo'],
          mergeMode: 'green',
          paused: false,
          createdAt: '2026-11-03T00:00:00.000Z',
        });
        await watches.onBatch([], [backlogWritten('later')]);
        expect(received).toHaveLength(3);
        expect(Object.keys(received[2].part.changed ?? {})).toContain('backlogs');
      } finally {
        rows.onModuleDestroy();
      }
    }));

  it('leaves a `figures` watcher alone for an in-flight spend, which moves no stored figure', () =>
    withApp(async (app) => {
      await seedBacklogs(app);
      const rows = app.get(RunListRows);
      const watches = noWatches();
      serviceOn(app, watches);
      const received: unknown[] = [];
      watches.connect({ id: 'socket-1', login: null, emit: (_event, payload) => received.push(payload) });
      try {
        await watches.watch('socket-1', 'figures', { tz: 0 });
        await app.get(BacklogRepository).saveBacklog({
          name: 'news',
          owner: 'ada',
          repositories: ['repo'],
          mergeMode: 'green',
          paused: false,
          createdAt: '2026-11-02T00:00:00.000Z',
        });
        await watches.onBatch([{ kind: 'run', key: 'live', columns: ['spentUsd'] }], []);
        expect(received).toHaveLength(1);
        await watches.onBatch([{ kind: 'run', key: 'live', columns: ['spentUsd', 'status'] }], []);
        expect(received).toHaveLength(2);
      } finally {
        rows.onModuleDestroy();
      }
    }));

  it('reads only the backlog a run change names, lays it over the held view and sums All backlogs again', () =>
    withApp(async (app) => {
      await seedBacklogs(app);
      const rows = app.get(RunListRows);
      const watches = noWatches();
      serviceOn(app, watches);
      const received: Array<{ part: { view?: { backlogs: unknown[] }; changed?: Record<string, unknown> } }> = [];
      watches.connect({ id: 'socket-1', login: null, emit: (_event, payload) => received.push(payload as never) });
      try {
        await watches.watch('socket-1', 'figures', { tz: 0 });
        const meter = meterDatabase(app.get(DataSource));
        // A return of `live` in `shop` moves its backlog's figures and All backlogs.
        const live = await app.get(DataSource).getRepository(RunEntity).findOneByOrFail({ key: 'live' });
        await sendBack(app, live, 'checks', '2026-11-10T08:00:00.000Z');

        const { sources } = await meter.measure(() => watches.onBatch([runChanged('live')], []));

        const part = received[1].part.changed as { backlogs: { backlog: string }[]; all: unknown };
        expect(part.backlogs.map(({ backlog }) => backlog)).toEqual(['shop', 'idle', 'blog']);
        expect(Object.keys(received[1].part.changed ?? {}).sort()).toEqual(['all', 'backlogs']);
        const quarterReads = sources.filter((source) => /\bfigure_quarters\b/.test(source));
        expect(quarterReads).toEqual([]);
        const runReads = sources.filter((source) => /subtasks_usd AS/.test(source));
        expect(runReads.every((source) => /top\.backlog_id IN|run\.key IN/.test(source))).toBe(true);
      } finally {
        rows.onModuleDestroy();
      }
    }));
});
