import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import type { OverviewView } from '../../contract/api';
import { NEEDS_ANSWERS } from '../../contract/reasons/reason-words';
import type { ReadinessItem } from '../../contract/views/readiness';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { backgroundWork } from '../../core/runtime/background-work';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { RunListRows } from '../run-queries/run-list/rows';
import { seededBoot } from '../runs-boot.spec-helpers';
import { countQueries, operationEnded } from '../../testing/query-count.spec-helpers';
import { createTestApp } from '../../testing/test-app';
import { meterDatabase, type DatabaseMeter } from '../database-meter.spec-helpers';
import { OverviewController } from './overview.controller';
import {
  NOW,
  WARSAW,
  backlogFactsOn,
  keepMerge,
  overviewOn,
  plannedSeed,
  seedMilestone,
  seedMilestoneOf,
  seedRun,
  seedTurn,
  sendBack,
  spend,
  type SeedApp,
} from './overview.spec-helpers';

type App = Awaited<ReturnType<typeof seededBoot>>;

async function withApp(body: (app: App) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-overview-')));
  try {
    await body(app);
  } finally {
    await app.close();
  }
}

/**
 * Today is 10 Nov, 12:30 in Warsaw. The active milestone holds `solo` (merged) and the planned `later`, which waits for it;
 * `slow` is merged on 9 Nov with a return from the checks; `epic` merged today with two merged tasks; `live` works now.
 * A planner turn of the milestone ended today and another one before the week.
 */
async function seedFixture(app: SeedApp): Promise<void> {
  const data = app.get(DataSource);
  const { backlogId, milestoneId } = await seedMilestone(app);
  const task = (slug: string, position: number, depends: string[] = []) => ({
    backlogId,
    milestoneId,
    slug,
    position,
    depends,
  });
  const solo = await seedRun(data, {
    key: 'solo',
    createdAt: '2026-11-08T09:00:00.000Z',
    mergedAt: '2026-11-10T08:15:00.000Z',
    keepLater: true,
    task: task('solo', 1),
  });
  await spend(app, solo, 2, '2026-11-10T08:00:00.000Z');
  await spend(app, solo, 1, '2026-11-10T08:10:00.000Z', 'code-review');
  await seedRun(data, {
    ...plannedSeed({ key: 'later', createdAt: '2026-11-08T09:00:00.000Z' }),
    task: task('later', 2, ['solo']),
  });
  const slow = await seedRun(data, {
    key: 'slow',
    createdAt: '2026-11-08T09:00:00.000Z',
    mergedAt: '2026-11-09T12:00:00.000Z',
    keepLater: true,
  });
  await spend(app, slow, 3, '2026-11-09T11:00:00.000Z');
  await sendBack(app, slow, 'checks', '2026-11-09T11:30:00.000Z');
  const epic = await seedRun(data, {
    key: 'epic',
    createdAt: '2026-11-08T09:00:00.000Z',
    mergedAt: '2026-11-10T10:00:00.000Z',
    keepLater: true,
  });
  await spend(app, epic, 1, '2026-11-08T10:00:00.000Z', 'plan');
  const first = await seedRun(data, {
    key: 'epic-a',
    createdAt: '2026-11-08T09:30:00.000Z',
    mergedAt: '2026-11-09T09:00:00.000Z',
    keepLater: true,
    parent: epic.id,
  });
  await spend(app, first, 2, '2026-11-09T08:00:00.000Z');
  const second = await seedRun(data, {
    key: 'epic-b',
    createdAt: '2026-11-08T09:30:00.000Z',
    mergedAt: '2026-11-10T09:45:00.000Z',
    keepLater: true,
    parent: epic.id,
  });
  await spend(app, second, 4, '2026-11-10T09:30:00.000Z');
  // The merges are kept once the spend and the returns are: a merge adds what the run holds when it ends.
  for (const run of [solo, slow, first, second, epic]) await keepMerge(data, run);
  await seedRun(data, { key: 'live', createdAt: '2026-11-10T09:00:00.000Z' });
  await seedTurn(app, { backlogId, milestoneId, usd: 5, finishedAt: '2026-11-10T07:00:00.000Z' });
  await seedTurn(app, { backlogId, milestoneId, usd: 3, finishedAt: '2026-10-01T07:00:00.000Z' });
}

async function overviewOf(app: App, tz = WARSAW): Promise<OverviewView> {
  const rows = app.get(RunListRows);
  try {
    return await overviewOn(app).answer((await rows.read()).view, tz);
  } finally {
    await backgroundWork.settled();
  }
}

/**
 * Two backlogs. `shop` (repositories web and api): M0 accepted with one merged task, M1 active with `solo` merged after
 * a return from each kind, an epic merged with two subtasks, `live` working and `later` planned, M2 queued with a planned
 * task, M3 empty. `blog` (site): M1 active with `post` waiting for a person, M2 accepted. web is red, api is green.
 */
async function seedScopes(app: App): Promise<void> {
  const data = app.get(DataSource);
  const shop = await seedMilestone(app, { name: 'shop', repositories: ['web', 'api'] });
  const task = (backlogId: number, milestoneId: number, slug: string, position: number, depends: string[] = []) => ({
    backlogId,
    milestoneId,
    slug,
    position,
    depends,
  });
  const accepted = await seedMilestoneOf(app, shop.backlogId, 0, 'accepted');
  const queued = await seedMilestoneOf(app, shop.backlogId, 2, 'queued');
  await seedMilestoneOf(app, shop.backlogId, 3, 'queued');
  const old = await seedRun(data, {
    key: 'old',
    createdAt: '2026-11-02T09:00:00.000Z',
    mergedAt: '2026-11-03T09:00:00.000Z',
    task: task(shop.backlogId, accepted, 'old', 1),
  });
  await spend(app, old, 2, '2026-11-03T08:00:00.000Z');
  const solo = await seedRun(data, {
    key: 'solo',
    createdAt: '2026-11-08T09:00:00.000Z',
    mergedAt: '2026-11-10T08:15:00.000Z',
    task: task(shop.backlogId, shop.milestoneId, 'solo', 1),
  });
  await spend(app, solo, 2, '2026-11-10T08:00:00.000Z');
  for (const counter of ['review', 'checks', 'pipeline'])
    await sendBack(app, solo, counter, '2026-11-09T11:30:00.000Z');
  const epic = await seedRun(data, {
    key: 'epic',
    createdAt: '2026-11-08T09:00:00.000Z',
    mergedAt: '2026-11-10T10:00:00.000Z',
    keepLater: true,
    task: task(shop.backlogId, shop.milestoneId, 'epic', 2),
  });
  await spend(app, epic, 1, '2026-11-08T10:00:00.000Z', 'plan');
  for (const [key, usd] of [
    ['epic-a', 2],
    ['epic-b', 4],
  ] as const) {
    const child = await seedRun(data, {
      key,
      createdAt: '2026-11-08T09:30:00.000Z',
      mergedAt: '2026-11-10T09:00:00.000Z',
      parent: epic.id,
    });
    await spend(app, child, usd, '2026-11-09T08:00:00.000Z');
  }
  await keepMerge(data, epic);
  await seedRun(data, {
    key: 'live',
    createdAt: '2026-11-10T09:00:00.000Z',
    task: task(shop.backlogId, shop.milestoneId, 'live', 3),
  });
  await seedRun(data, {
    ...plannedSeed({ key: 'later', createdAt: '2026-11-08T09:00:00.000Z' }),
    task: task(shop.backlogId, shop.milestoneId, 'later', 4, ['solo']),
  });
  await seedRun(data, {
    ...plannedSeed({ key: 'next', createdAt: '2026-11-08T09:00:00.000Z' }),
    task: task(shop.backlogId, queued, 'next', 1),
  });
  await seedTurn(app, {
    backlogId: shop.backlogId,
    milestoneId: shop.milestoneId,
    usd: 5,
    finishedAt: '2026-11-10T07:00:00.000Z',
  });

  const blog = await seedMilestone(app, { name: 'blog', repositories: ['site'] });
  const done = await seedMilestoneOf(app, blog.backlogId, 2, 'accepted');
  await seedRun(data, {
    key: 'post',
    createdAt: '2026-11-10T08:00:00.000Z',
    state: 'waiting',
    stateReason: JSON.stringify({ code: NEEDS_ANSWERS, message: 'Asks', on: 'person' }),
    task: task(blog.backlogId, blog.milestoneId, 'post', 1),
  });
  await seedRun(data, {
    key: 'earlier',
    createdAt: '2026-11-01T09:00:00.000Z',
    mergedAt: '2026-11-02T09:00:00.000Z',
    task: task(blog.backlogId, done, 'earlier', 1),
  });

  const backlogs = app.get(BacklogRepository);
  await backlogs.recordEvent(shop.backlogId, 'main-red:web:abc', 'main-red', { repository: 'web', head: 'abc' });
  await backlogs.recordEvent(shop.backlogId, 'main-green:api:def', 'main-green', { repository: 'api', head: 'def' });
}

const FAILING_DOCKER: ReadinessItem = {
  id: 'docker',
  status: 'fail',
  line: 'Docker is not running',
  short: 'Docker is down',
  action: 'Start Docker',
};

describe('OverviewService scopes', () => {
  it('gives one scope per backlog and one for All backlogs, each with its figures', () =>
    withApp(async (app) => {
      await seedScopes(app);
      const { scopes } = await overviewOf(app);
      const [shop, blog, all] = scopes;

      expect(scopes.map(({ backlog }) => backlog)).toEqual(['shop', 'blog', null]);
      expect(shop.milestones.map(({ number, status }) => [number, status])).toEqual([
        [0, 'accepted'],
        [1, 'active'],
        [2, 'queued'],
        [3, 'queued'],
      ]);
      const [first, active, queued, empty] = shop.milestones;
      expect(active).toMatchObject({ title: 'Checkout', goal: 'The goal of milestone 1, word for word.' });
      expect(active.block.tasks).toMatchObject({
        merged: 2,
        running: 1,
        waiting: 1,
        total: 4,
        percent: 50,
        epics: 1,
        subtasks: 2,
      });
      expect(active.block.sentBack).toEqual({ review: 1, checks: 1, pipeline: 1, total: 3 });
      expect(active.block.time).toMatchObject({ finished: false, startedAt: '2026-11-08T09:00:00.000Z' });
      expect(active.block.money.epic).toMatchObject({ finished: 1, subtasks: 2 });
      expect(active.block.money.total.plannerUsd).toBe(5);
      expect(first.block.time).toMatchObject({ finished: true, endAt: '2026-11-03T09:00:00.000Z' });
      expect(queued.block.tasks).toMatchObject({ merged: 0, total: 1, percent: 0 });
      expect(queued.block.time.startedAt).toBeNull();
      expect(empty.block.tasks).toMatchObject({ total: 0, percent: 0 });

      expect(shop.activePercent).toBe(50);
      expect(shop.all.tasks).toMatchObject({ merged: 3, total: 6, repositories: 2 });
      expect(shop.lastMergeAt).toBe('2026-11-10T10:00:00.000Z');
      expect(shop.sinceMergeMs).toBe(NOW - Date.parse('2026-11-10T10:00:00.000Z'));
      expect(shop.main).toEqual({ repositories: 2, red: ['web'], green: 1, unchecked: 0 });
      expect(shop.state).toEqual({ kind: 'moving' });
      expect(shop.working.runs.map(({ key }) => key)).toEqual(['live']);
      expect(shop.working.count).toBe(1);
      expect(blog.working).toEqual({ runs: [], count: 0 });
      expect(all.working.count).toBe(1);

      expect(blog.state).toEqual({ kind: 'waits', count: 1 });
      expect(blog.main).toEqual({ repositories: 1, red: [], green: 0, unchecked: 1 });
      expect(blog.milestones.map(({ number }) => number)).toEqual([1, 2]);
      expect(all.state).toEqual({ kind: 'waits', count: 1 });
      expect(all.milestones).toEqual([]);
      expect(all.all.tasks).toMatchObject({ merged: 4, total: 8, repositories: 3 });
      expect(all.all.sentBack.total).toBe(3);
      expect(all.activePercent).toBeNull();
    }));

  it('shows a failing readiness item as the blocked state of every scope', () =>
    withApp(async (app) => {
      await seedScopes(app);
      const rows = app.get(RunListRows);
      try {
        const { scopes } = await overviewOn(app, [FAILING_DOCKER]).answer((await rows.read()).view, WARSAW);
        expect(scopes.map(({ state }) => state)).toEqual(Array(3).fill({ kind: 'blocked', why: 'Docker is down' }));
      } finally {
        rows.onModuleDestroy();
      }
    }));

  it('answers from figuresOf as it answers directly', () =>
    withApp(async (app) => {
      await seedScopes(app);
      const rows = app.get(RunListRows);
      try {
        const { view } = await rows.read();
        const service = overviewOn(app);
        const facts = await backlogFactsOn(app, new FakeClock(NOW)).reread();
        const figures = await service.figuresOf(WARSAW, facts, view);
        expect(figures.answer(view, facts, NOW).scopes).toHaveLength(3);
        expect(figures.answer(view, facts, NOW)).toEqual(await service.answer(view, WARSAW));
      } finally {
        rows.onModuleDestroy();
      }
    }));
});

describe('OverviewService', () => {
  describe('under the meter', () => {
    const reads = (sources: string[], table: string): string[] =>
      sources.filter((source) => new RegExp(`\\b(FROM|JOIN)\\s+["\`]?${table}["\`]?\\b`, 'i').test(source));
    // The statement that selects the runs' own kept figures, one row per run.
    const runRows = (sources: string[]): string[] => sources.filter((source) => /\bsubtasks_usd AS\b/.test(source));
    // The statements that count the merged runs of a range: none, the answer reads the kept figures only.
    const counting = (sources: string[]): string[] => sources.filter((source) => /\bunit_values\b/.test(source));

    async function measured(app: App, meter: DatabaseMeter) {
      const rows = app.get(RunListRows);
      const view = (await rows.read()).view;
      const service = overviewOn(app);
      try {
        return await meter.measure(() => service.answer(view, WARSAW));
      } finally {
        await backgroundWork.settled();
      }
    }

    it('reads only kept numbers: the quarter rows, the totals and what the database counts of the runs, and the statements stay fixed as runs grow', () =>
      withApp(async (app) => {
        await seedFixture(app);
        const meter = meterDatabase(app.get(DataSource));
        await overviewOf(app);
        const before = await measured(app, meter);
        // Open runs of last month outside the day: more rows, the same statements.
        const data = app.get(DataSource);
        for (let index = 0; index < 20; index += 1) {
          const run = await seedRun(data, { key: `old-${index}`, createdAt: '2026-09-01T09:00:00.000Z' });
          await spend(app, run, 1, '2026-09-01T10:00:00.000Z');
        }
        // More backlogs, each with a milestone and a repository: the backlog facts are read in the same statements.
        for (const name of ['blog', 'docs']) await seedMilestone(app, { name });
        // A write before the earliest quarter makes the next read find the earliest again, once.
        await overviewOf(app);
        const after = await measured(app, meter);

        for (const { sources } of [before, after]) {
          for (const table of ['step_stats', 'agent_exchanges', 'loop_events', 'backlog_turns', 'documents']) {
            expect(reads(sources, table)).toEqual([]);
          }
          expect(reads(sources, 'figure_quarters').length).toBeGreaterThan(0);
          // No run's row comes back, and no statement counts the runs: all time reads the kept figures.
          expect(runRows(sources)).toEqual([]);
          expect(counting(sources)).toEqual([]);
        }
        expect(after.statements).toBe(before.statements);
        // The backlog `shop` shows what it showed before the runs and the backlogs were added.
        const shopOf = (scopes: OverviewView['scopes']) => scopes.find(({ backlog }) => backlog === 'shop');
        expect(shopOf(after.result.scopes)).toEqual(shopOf(before.result.scopes));
      }));
  });
});

describe('OverviewController', () => {
  function controller(): OverviewController {
    return new OverviewController(
      { read: async () => ({ view: { runs: [] } }) } as unknown as RunListRows,
      {
        answer: async (_view: unknown, tz: number) => ({ scopes: [], tz }) as unknown as OverviewView,
      } as never,
    );
  }

  it('answers the offset it is given', async () => {
    expect(await controller().answer({ tz: 60 })).toMatchObject({ tz: 60 });
  });
});

describe('GET /overview', () => {
  it('answers the scopes in its own request operation, inside the page budget, with no finding', async () => {
    const app = await createTestApp();
    try {
      app.clock.advance(NOW - app.clock.now());
      await seedFixture(app.app);
      const { cookie } = await app.sessionCookie('test-admin');
      const get = () => fetch(`${app.url}/overview?tz=${WARSAW}`, { headers: { cookie } });
      await get();

      const ended = operationEnded('GET /overview');
      const counted = await countQueries(app.app, async () => {
        const answer = await get();
        return { answer, report: await ended };
      });

      const shown = (await counted.result.answer.json()) as OverviewView;
      expect(shown.scopes.map(({ backlog }) => backlog)).toEqual(['shop', null]);
      expect(counted.result.report.statements.length).toBeLessThanOrEqual(15);
      expect(counted.findings).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
