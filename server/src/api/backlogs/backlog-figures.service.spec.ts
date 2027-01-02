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
import { UnitReads } from '../../history/kept-figures/units/unit-reads';
import { BacklogSummaryReads } from '../../history/backlog/summary-reads';
import type { ViewPart } from '../../contract/views/live';
import { applyViewPart } from '../../contract/views/live-parts';
import type { BacklogFigures, BacklogFiguresView } from '../../contract/backlog/figures';
import { isSpendOnly, type BacklogChange, type LiveChange } from '../../live/change';
import { taskFiguresOn } from '../../pipeline/backlog/queries.spec-helpers';
import type { ReadinessService } from '../../readiness/readiness.service';
import { noWatches, backlogWritten, runChanged } from '../live.gateway.spec-helpers';
import type { LiveWatches } from '../../live/watch-registry';
import { RunListRows } from '../run-queries/run-list/rows';
import { seededBoot } from '../runs-boot.spec-helpers';
import { countQueries, operationEnded } from '../../testing/query-count.spec-helpers';
import { createTestApp } from '../../testing/test-app';
import { MAX_TZ_OFFSET } from '../stats/counting';
import {
  NOW,
  overviewOn,
  plannedSeed,
  seedMilestone,
  seedMilestoneOf,
  seedRun,
  sendBack,
} from '../overview/overview.spec-helpers';
import { BacklogFacts } from '../overview/scopes/backlog-facts';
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
 * `shop`: M1 active with a merged, a running, a blocked and a planned task, M2 queued with a planned task. `idle`: M1
 * active with no task. `blog`: M1 accepted.
 */
async function seedBacklogs(app: App): Promise<void> {
  const data = app.get(DataSource);
  const shop = await seedMilestone(app, { name: 'shop' });
  const queued = await seedMilestoneOf(app, shop.backlogId, 2, 'queued');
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
  await seedRun(data, { ...plannedSeed({ key: 'idea', createdAt: at }), task: task(queued, 'idea', 1) });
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

/**
 * The service over the app, with the held facts its live reads answer from. `batch` lays a batch over the facts and then
 * hands it to the watches, as the publisher does: a spend alone moves no stored figure and is not laid over them.
 * `readiness.fails` makes the readiness report refuse, as a rebuild that fails would.
 */
function serviceOn(app: App, watches?: LiveWatches) {
  const clock = new FakeClock(NOW);
  const overview = overviewOn(app);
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
  const service = new BacklogFiguresService(
    clock,
    app.get(RunListRows),
    overview,
    app.get(FigureReads),
    facts,
    app.get(BacklogRepository),
    watches,
  );
  const batch = async (changes: LiveChange[], backlogChanges: BacklogChange[]): Promise<void> => {
    const stored = changes.filter((change) => !isSpendOnly(change));
    if (stored.length > 0 || backlogChanges.length > 0) await facts.apply(stored, backlogChanges);
    await watches?.onBatch(changes, backlogChanges);
  };
  return { service, batch, readiness };
}

/** The task total of a backlog's active milestone, as its scope's block counts it; null with no active milestone. */
function activeTotal(figures: BacklogFigures | undefined): number | null {
  return figures?.scope.milestones.find(({ status }) => status === 'active')?.block.tasks.total ?? null;
}

describe('BacklogFiguresService', () => {
  it('gives each backlog its group, the Overview scope, the queued blocks, the blocked count and the change time', () =>
    withApp(async (app) => {
      await seedBacklogs(app);
      const rows = app.get(RunListRows);
      try {
        const view = await serviceOn(app).service.read();
        const overview = await overviewOn(app).answer((await rows.read()).view, 0);
        const [shop, , blog] = view.backlogs;

        expect(view.backlogs.map(({ backlog, group, shown }) => [backlog, group, shown])).toEqual([
          ['shop', 'working', 1],
          ['idle', 'not-started', 1],
          ['blog', 'done', 1],
        ]);
        for (const figures of view.backlogs) {
          expect(figures.scope).toEqual(overview.scopes.find(({ backlog }) => backlog === figures.backlog));
        }
        expect(view.all).toEqual(overview.scopes.find(({ backlog }) => backlog === null));
        expect(
          shop.scope.milestones
            .filter(({ status }) => status === 'queued')
            .map(({ number, block }) => [number, block.tasks.total]),
        ).toEqual([[2, 1]]);
        expect(shop.scope.milestones.map(({ number, status }) => [number, status])).toEqual([
          [1, 'active'],
          [2, 'queued'],
        ]);
        expect(shop.scope.milestones[0].block.sentBack).toEqual({ review: 1, checks: 1, pipeline: 1, total: 3 });
        expect(blog.scope.milestones.map(({ status }) => status)).toEqual(['accepted']);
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
      const { service, batch } = serviceOn(app, watches);
      const received: Array<{ part: { view?: unknown; changed?: Record<string, unknown> } }> = [];
      watches.connect({ id: 'socket-1', login: null, emit: (_event, payload) => received.push(payload as never) });
      try {
        const meter = meterDatabase(app.get(DataSource));
        const quarters = (sources: string[]) => sources.filter((source) => /\bfigure_quarters\b/.test(source));

        const first = await meter.measure(() => watches.watch('socket-1', 'figures', { tz: 0 }));
        const live = await app.get(DataSource).getRepository(RunEntity).findOneByOrFail({ key: 'live' });
        await sendBack(app, live, 'review', '2026-11-10T08:00:00.000Z', 'review_code');
        const later = await meter.measure(() => batch([runChanged('live')], []));
        const whole = await meter.measure(() => service.read());

        expect(received).toHaveLength(2);
        expect(quarters(first.sources)).toEqual([]);
        expect(quarters(later.sources)).toEqual([]);
        expect(quarters(whole.sources)).toEqual([]);
        const overview = await overviewOn(app).answer((await rows.read()).view, 0);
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
        providers: [{ provide: BacklogFiguresService, useValue: serviceOn(app).service }],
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
      const { batch } = serviceOn(app, watches);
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

        await batch([runChanged('live')], []);
        await batch([], [backlogWritten('shop')]);
        await batch([], []);
        expect(received).toHaveLength(1);

        await app.get(BacklogRepository).saveBacklog({
          name: 'news',
          owner: 'ada',
          repositories: ['repo'],
          mergeMode: 'green',
          paused: false,
          createdAt: '2026-11-02T00:00:00.000Z',
        });
        await batch([runChanged('live')], [backlogWritten('news')]);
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
        await batch([], [backlogWritten('later')]);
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
      const { batch } = serviceOn(app, watches);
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
        await batch([{ kind: 'run', key: 'live', columns: ['spentUsd'] }], []);
        expect(received).toHaveLength(1);
        await batch([{ kind: 'run', key: 'live', columns: ['spentUsd', 'status'] }], []);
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
      const { batch } = serviceOn(app, watches);
      const received: Array<{ part: { view?: { backlogs: unknown[] }; changed?: Record<string, unknown> } }> = [];
      watches.connect({ id: 'socket-1', login: null, emit: (_event, payload) => received.push(payload as never) });
      try {
        await watches.watch('socket-1', 'figures', { tz: 0 });
        const meter = meterDatabase(app.get(DataSource));
        // A return of `live` in `shop` moves its backlog's figures and All backlogs.
        const live = await app.get(DataSource).getRepository(RunEntity).findOneByOrFail({ key: 'live' });
        await sendBack(app, live, 'checks', '2026-11-10T08:00:00.000Z');

        const { sources } = await meter.measure(() => batch([runChanged('live')], []));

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

  /** A watcher of the figures, and the view its parts have built up. */
  function shownTo(watches: LiveWatches) {
    const shown: { view: BacklogFiguresView | null } = { view: null };
    watches.connect({
      id: 'socket-1',
      login: null,
      emit: (_event, payload) => {
        shown.view = applyViewPart(shown.view, (payload as { part: ViewPart<BacklogFiguresView> }).part);
      },
    });
    return shown;
  }

  it('shows after a run change what a fresh read shows, with no backlog, milestone, main event, merge or readiness read', () =>
    withApp(async (app) => {
      await seedBacklogs(app);
      const rows = app.get(RunListRows);
      const watches = noWatches();
      const { batch, readiness } = serviceOn(app, watches);
      const shown = shownTo(watches);
      try {
        await watches.watch('socket-1', 'figures', { tz: 0 });
        const live = await app.get(DataSource).getRepository(RunEntity).findOneByOrFail({ key: 'live' });
        await sendBack(app, live, 'checks', '2026-11-10T08:00:00.000Z');
        const fresh = await serviceOn(app).service.read();
        const repository = app.get(BacklogRepository);
        const backlogs = repository as unknown as Record<string, () => Promise<never>>;
        for (const name of ['findBacklog', 'allMilestones', 'milestones', 'latestMainEvents', 'lastMerges']) {
          backlogs[name] = () => Promise.reject(new Error(`${name} was read`));
        }
        readiness.fails = true;

        await batch([{ kind: 'loop', key: 'live' }], []);

        expect(shown.view).toEqual(fresh);
        expect(shown.view?.backlogs[0].scope.milestones[0].block.sentBack.checks).toBe(2);
      } finally {
        rows.onModuleDestroy();
      }
    }));

  it('sends the backlog scope with its new `paused` after a pause and after a resume, each from one change', () =>
    withApp(async (app) => {
      await seedBacklogs(app);
      const rows = app.get(RunListRows);
      const watches = noWatches();
      const { batch } = serviceOn(app, watches);
      const shown = shownTo(watches);
      const pausedOf = () => shown.view?.backlogs.map(({ scope }) => [scope.backlog, scope.paused]);
      const setPaused = async (paused: boolean) => {
        const repository = app.get(BacklogRepository);
        await repository.saveBacklog({ ...(await repository.findBacklog('shop'))!, paused });
        await batch([], [backlogWritten('shop')]);
      };
      try {
        await watches.watch('socket-1', 'figures', { tz: 0 });
        expect(pausedOf()).toEqual([
          ['shop', false],
          ['idle', false],
          ['blog', false],
        ]);
        await setPaused(true);
        expect(pausedOf()).toEqual([
          ['shop', true],
          ['idle', false],
          ['blog', false],
        ]);
        await setPaused(false);
        expect(pausedOf()).toEqual([
          ['shop', false],
          ['idle', false],
          ['blog', false],
        ]);
      } finally {
        rows.onModuleDestroy();
      }
    }));

  it('leaves a deleted epic and its parts out of the held rows, and shows what a fresh read shows', () =>
    withApp(async (app) => {
      await seedBacklogs(app);
      const data = app.get(DataSource);
      const milestones = await app.get(BacklogRepository).allMilestones();
      const { backlogId, id: milestoneId } = milestones.find(
        ({ backlogName, number }) => backlogName === 'shop' && number === 1,
      ) as (typeof milestones)[number];
      const epic = await seedRun(data, {
        key: 'epic',
        createdAt: '2026-11-08T09:00:00.000Z',
        task: { backlogId, milestoneId, slug: 'epic', position: 5 },
      });
      await seedRun(data, { key: 'epic-a', createdAt: '2026-11-08T09:30:00.000Z', parent: epic.id });
      const rows = app.get(RunListRows);
      const watches = noWatches();
      const { batch } = serviceOn(app, watches);
      const shown = shownTo(watches);
      try {
        await watches.watch('socket-1', 'figures', { tz: 0 });
        const before = activeTotal(shown.view?.backlogs[0]);
        const runs = data.getRepository(RunEntity);
        await runs.delete({ key: 'epic-a' });
        await runs.delete({ key: 'epic' });
        const fresh = await serviceOn(app).service.read();

        await batch(
          [
            { kind: 'removed', key: 'epic-a' },
            { kind: 'removed', key: 'epic' },
          ],
          [],
        );

        expect(activeTotal(shown.view?.backlogs[0])).toBe((before as number) - 1);
        expect(shown.view).toEqual(fresh);
      } finally {
        rows.onModuleDestroy();
      }
    }));
});

describe('GET /backlog-figures', () => {
  it('answers inside the read budget in its own request operation, with no finding', async () => {
    const app = await createTestApp();
    try {
      const data = app.app.get(DataSource);
      const shop = await seedMilestone(app.app, { name: 'shop' });
      const task = (slug: string, position: number, depends: string[] = []) => ({
        backlogId: shop.backlogId,
        milestoneId: shop.milestoneId,
        slug,
        position,
        depends,
      });
      const at = '2026-11-08T09:00:00.000Z';
      await seedRun(data, {
        key: 'first',
        createdAt: at,
        mergedAt: '2026-11-10T08:00:00.000Z',
        task: task('first', 1),
      });
      await seedRun(data, { key: 'second', createdAt: at, task: task('second', 2, ['first']) });
      await seedRun(data, { ...plannedSeed({ key: 'third', createdAt: at }), task: task('third', 3, ['second']) });
      const { cookie } = await app.sessionCookie('test-admin');
      const get = () => fetch(`${app.url}/backlog-figures?tz=0`, { headers: { cookie } });
      await get();

      const ended = operationEnded('GET /backlog-figures');
      const counted = await countQueries(app.app, async () => {
        const answer = await get();
        return { answer, report: await ended };
      });

      const shown = (await counted.result.answer.json()) as BacklogFiguresView;
      expect(shown.backlogs.map((figures) => [figures.backlog, activeTotal(figures)])).toEqual([['shop', 3]]);
      // The two open tasks wait on each other, so the estimate is worked out over their chain of dependencies.
      expect(shown.backlogs[0].scope.milestones[0].block.time).toMatchObject({ leftMs: 9_600_000, noEstimate: null });
      expect(counted.result.report.statements.length).toBeLessThanOrEqual(8);
      expect(counted.findings).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
