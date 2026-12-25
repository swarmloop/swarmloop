import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import type { OverviewRange, OverviewView } from '../../contract/api';
import { NEEDS_ANSWERS } from '../../contract/reasons/reason-words';
import type { ReadinessItem } from '../../contract/views/readiness';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { backgroundWork } from '../../core/runtime/background-work';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { StatsRepository } from '../../history/stats/stats.repository';
import { backlogQueriesOn } from '../../pipeline/backlog/queries.spec-helpers';
import { Clock } from '../../core/clock';
import { REBASE_COUNTER } from '../../history/visits/loop-detail';
import { RunListRows } from '../run-queries/run-list/rows';
import { seededBoot } from '../runs-boot.spec-helpers';
import { countQueries, operationEnded } from '../../testing/query-count.spec-helpers';
import { createTestApp } from '../../testing/test-app';
import { meterDatabase, type DatabaseMeter } from '../database-meter.spec-helpers';
import { StatsReport } from '../stats/report';
import { rangeStart } from '../stats/stats';
import { AllTimeFactsService } from './all-time-facts';
import { OverviewController } from './overview.controller';
import { runsInRange } from './overview.service';
import { RANGE_DAYS } from './period/period';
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

async function overviewOf(app: App, range: OverviewRange, tz = WARSAW): Promise<OverviewView> {
  const rows = app.get(RunListRows);
  try {
    return await overviewOn(app).answer((await rows.read()).view, range, tz);
  } finally {
    await backgroundWork.settled();
  }
}

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);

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
      const { scopes } = await overviewOf(app, 'all');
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
        const { scopes } = await overviewOn(app, [FAILING_DOCKER]).answer((await rows.read()).view, 'all', WARSAW);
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
        const figures = await service.figuresOf('all', WARSAW, facts);
        const allTime = await new AllTimeFactsService(app.get(FigureReads)).of(facts.runs);
        const answer = figures.answer(view, allTime, facts, NOW);
        expect(answer.scopes).toHaveLength(3);
        expect(answer).toEqual(await service.answer(view, 'all', WARSAW));
      } finally {
        rows.onModuleDestroy();
      }
    }));
});

describe('OverviewService', () => {
  it('counts the day by hour and holds the day equal to its bucket in GET /stats', () =>
    withApp(async (app) => {
      await seedFixture(app);

      const { period, money } = await overviewOf(app, 'day');
      const stats = await new StatsReport(app.get(FigureReads), app.get(StatsRepository), {
        now: () => NOW,
      } as Clock).report({ days: 7, tz: WARSAW });

      expect(period.buckets).toHaveLength(24);
      // 08:00 the planner turn, 09:00 solo's 2 and 1, 10:00 epic-b's 4; the merges of 09:15 and 11:00.
      expect(period.buckets.map(({ usd }) => usd).filter(Boolean)).toEqual([5, 3, 4]);
      expect(period.buckets.filter(({ merged }) => merged).map(({ label, merged }) => [label, merged])).toEqual([
        ['09', 1],
        ['', 1],
      ]);
      expect(sum(period.buckets.map(({ usd }) => usd))).toBe(period.usd);
      expect(period.usd).toBe(12);
      expect(period.merged).toBe(2);
      expect(period.usd).toBe(stats.days.find(({ day }) => day === '2026-11-10')?.usd);
      expect(period.merged).toBe(stats.days.find(({ day }) => day === '2026-11-10')?.merged);
      expect(period.buckets.slice(13).every(({ future, usd }) => future && usd === 0)).toBe(true);
      expect(money).toEqual({ reviewers: 1, code: 6, planning: 0, backlogPlanner: 5 });
      expect(sum(Object.values(money))).toBe(period.usd);
    }));

  it('counts the week, the 30 days and all by day, with a planner turn before the range only in all', () =>
    withApp(async (app) => {
      await seedFixture(app);

      const week = await overviewOf(app, 'week');
      const month = await overviewOf(app, '30d');
      const all = await overviewOf(app, 'all');

      expect(week.period.buckets.map(({ label }) => label)).toEqual([
        '4 Nov',
        '5 Nov',
        '6 Nov',
        '7 Nov',
        '8 Nov',
        '9 Nov',
        '10 Nov',
      ]);
      // Spend: the plan 1 on the 8th, 2 and 3 on the 9th, 3 and 4 and the turn 5 today.
      expect(week.period.buckets.map(({ usd }) => usd)).toEqual([0, 0, 0, 0, 1, 5, 12]);
      expect(week.period.usd).toBe(18);
      // The tasks of the epic merge inside it: solo, slow and epic are the three merges.
      expect(week.period.merged).toBe(3);
      expect(week.period.returns).toBe(1);
      expect(month.period.usd).toBe(18);
      expect(month.period.buckets).toHaveLength(30);
      expect(all.period.usd).toBe(21);
      expect(all.period.buckets[0].label).toBe('1 Oct');
      expect(week.period.busiest).toBe(6);
      expect(week.period.returnsPerTask).toBe(0.33);
    }));

  it('counts the tasks and the epics merged: an epic costs its tasks too and no turn is in a cost', () =>
    withApp(async (app) => {
      await seedFixture(app);

      const { units } = await overviewOf(app, 'week');

      // Tasks: solo 3, slow 3, epic-a 2 and epic-b 4. The epic: its plan 1 and its tasks' 2 and 4.
      expect(units.tasks).toMatchObject({ count: 4, averageUsd: 3, medianUsd: 3 });
      expect(units.epics).toMatchObject({ count: 1, medianTasks: 2, averageUsd: 7, medianUsd: 7 });
    }));

  it('counts a task created before the range and merged inside it in the units and the first-try fact, as the period counts its merge', () =>
    withApp(async (app) => {
      await seedFixture(app);
      const old = await seedRun(app.get(DataSource), {
        key: 'old',
        createdAt: '2026-10-20T09:00:00.000Z',
        mergedAt: '2026-11-10T08:30:00.000Z',
      });
      await spend(app, old, 2, '2026-10-25T10:00:00.000Z');
      await spend(app, old, 1, '2026-11-10T07:30:00.000Z');

      const day = await overviewOf(app, 'day');

      // Merged today: solo, old and the epic with its two tasks.
      expect(day.period.merged).toBe(3);
      expect(day.units.tasks).toMatchObject({ count: 4, averageUsd: 3, medianUsd: 3 });
      expect(day.units.epics.count).toBe(1);
      expect(day.facts.firstTry).toMatchObject({ merged: 4, firstTry: 4 });
    }));

  it('counts a return when it is recorded, so a day is the same in Day and Week and in GET /stats, also for a run created before it', () =>
    withApp(async (app) => {
      await seedFixture(app);
      const open = await seedRun(app.get(DataSource), { key: 'open', createdAt: '2026-11-09T09:00:00.000Z' });
      await sendBack(app, open, 'checks', '2026-11-10T07:00:00.000Z');
      const stats = (days: number) =>
        new StatsReport(app.get(FigureReads), app.get(StatsRepository), { now: () => NOW } as Clock).report({
          days,
          tz: WARSAW,
        });

      const day = await overviewOf(app, 'day');
      const week = await overviewOf(app, 'week');

      const today = (view: Awaited<ReturnType<typeof stats>>) => view.days.find(({ day: key }) => key === '2026-11-10');
      expect(day.period.returns).toBe(1);
      // The week also holds `slow`'s return of the 9th.
      expect(week.period.returns).toBe(2);
      expect(week.period.buckets[6].start).toBe(day.period.from);
      expect(day.returns[0]).toMatchObject({ name: 'Checks', count: 1 });
      expect(today(await stats(1))?.returns).toBe(1);
      expect(today(await stats(7))?.returns).toBe(1);
    }));

  it('does not count a task as merged on the first try when it was sent back before the range', () =>
    withApp(async (app) => {
      await seedFixture(app);
      const before = (await overviewOf(app, 'day')).facts.firstTry;
      const late = await seedRun(app.get(DataSource), {
        key: 'late',
        createdAt: '2026-11-08T09:00:00.000Z',
        mergedAt: '2026-11-10T08:45:00.000Z',
      });
      await sendBack(app, late, 'review', '2026-11-09T11:30:00.000Z');

      const { period, facts } = await overviewOf(app, 'day');

      // Sent back on the 9th and merged on the 10th: a task of today's Day, counted merged, and not first try.
      expect(facts.firstTry.merged).toBe(before.merged + 1);
      expect(facts.firstTry.firstTry).toBe(before.firstTry);
      expect(period.returns).toBe(0);
    }));

  it('counts the history line of an automatic rebase as no return: not in the period, the sources or the first try', () =>
    withApp(async (app) => {
      await seedFixture(app);
      const before = (await overviewOf(app, 'day')).facts.firstTry;
      const rebased = await seedRun(app.get(DataSource), {
        key: 'rebased',
        createdAt: '2026-11-10T06:00:00.000Z',
        mergedAt: '2026-11-10T08:45:00.000Z',
      });
      await sendBack(app, rebased, REBASE_COUNTER, '2026-11-10T07:30:00.000Z');

      const { period, returns, facts } = await overviewOf(app, 'day');

      expect(period.returns).toBe(0);
      expect(returns.every(({ count }) => count === 0)).toBe(true);
      expect(facts.firstTry).toEqual({ merged: before.merged + 1, firstTry: before.firstTry + 1, allTimeOneIn: 1 });
    }));

  it('sorts the returns by source, and leaves a planned run out of every count', () =>
    withApp(async (app) => {
      await seedFixture(app);

      const { returns, period } = await overviewOf(app, 'week');

      expect(returns[0]).toEqual({ name: 'Checks', kind: 'check', count: 1, retired: false });
      expect(sum(returns.map(({ count }) => count))).toBe(period.returns);
      // `later` is planned: it is no task merged or waiting in any count, and shows only in Up next.
      const { units } = await overviewOf(app, 'all');
      expect(units.tasks.count).toBe(4);
    }));

  it('works out the three facts', () =>
    withApp(async (app) => {
      await seedFixture(app);

      const { facts } = await overviewOf(app, 'week');

      // Of the four tasks merged one returned; all time reads the same four.
      expect(facts.firstTry).toEqual({ merged: 4, firstTry: 3, allTimeOneIn: 1 });
      expect(facts.epicInTasks).toMatchObject({ epicUsd: 7, taskUsd: 3 });
      expect(facts.priciestEpic).toMatchObject({ key: 'epic', tasks: 2, usd: 7, returns: 0 });
    }));

  it('gives a task the same median time in Tasks and epics and in Worth knowing: the time its agents worked', () =>
    withApp(async (app) => {
      await seedFixture(app);

      const { units, facts } = await overviewOf(app, 'all');

      // Every spend step works 60 s: solo has two, so it worked 120 s, and slow, epic-a and epic-b 60 s each, while
      // each ran a day or more from its start to its merge.
      expect(units.tasks.medianMs).toBe(60_000);
      expect(facts.epicInTasks?.taskMs).toBe(60_000);
      // An epic runs from its start to its done time, in both parts.
      expect(units.epics.medianMs).toBeGreaterThan(86_400_000);
      expect(facts.epicInTasks?.epicMs).toBe(units.epics.medianMs);
    }));

  it('shows what runs now and where the active milestone stands, its spend as the milestone cost of the backlog', () =>
    withApp(async (app) => {
      await seedFixture(app);

      const { running, milestones } = await overviewOf(app, 'week');
      const view = await backlogQueriesOn(app, app.get(Clock)).view('shop');

      expect(running.runs.map(({ key }) => key)).toEqual(['live']);
      expect(milestones).toHaveLength(1);
      expect(milestones[0]).toMatchObject({
        backlog: 'shop',
        title: 'Checkout',
        merged: 1,
        waiting: 1,
        total: 2,
        percent: 50,
        upNext: ['later'],
      });
      // The tasks' 3 and the two planner turns' 5 and 3, the turn before the range included.
      expect(milestones[0].cost).toEqual({ usd: 11, tasksUsd: 3, plannerUsd: 8 });
      expect(milestones[0].cost).toEqual(view.milestones[0].cost);
    }));

  it('answers from figuresOf as it answers directly', () =>
    withApp(async (app) => {
      await seedFixture(app);
      const rows = app.get(RunListRows);
      try {
        const { view } = await rows.read();
        const service = overviewOn(app);
        const facts = await backlogFactsOn(app, new FakeClock(NOW)).reread();
        const figures = await service.figuresOf('week', WARSAW, facts);
        const answer = figures.answer(
          view,
          await new AllTimeFactsService(app.get(FigureReads)).of(facts.runs),
          facts,
          NOW,
        );
        expect(answer).toEqual(await service.answer(view, 'week', WARSAW));
      } finally {
        rows.onModuleDestroy();
      }
    }));

  it('takes the runs of each range from the held rows as the run rows of that range read them', () =>
    withApp(async (app) => {
      await seedFixture(app);
      const reads = app.get(FigureReads);
      const { runs } = await backlogFactsOn(app, new FakeClock(NOW)).reread();

      for (const range of ['day', 'week', '30d', 'all'] as const) {
        const since = rangeStart(NOW, { days: RANGE_DAYS[range], tzOffset: WARSAW });
        expect(runsInRange(runs, since)).toEqual(await reads.runRows(since));
      }
      // A subtask created and done before the day is in it, because its epic was done in it.
      const since = rangeStart(NOW, { days: RANGE_DAYS.day, tzOffset: WARSAW });
      const keys = runsInRange(runs, since).map(({ key }) => key);
      expect(keys).toContain('epic-a');
      expect(keys).not.toContain('slow');
    }));

  it('takes the runs of one backlog from the held rows as the run rows of that backlog read them', () =>
    withApp(async (app) => {
      await seedScopes(app);
      const reads = app.get(FigureReads);
      const { runs } = await backlogFactsOn(app, new FakeClock(NOW)).reread();
      const backlogs = await app.get(BacklogRepository).listBacklogs();

      for (const { id } of backlogs) {
        expect(runsInRange(runs, null, [id as number])).toEqual(
          await reads.runRows(null, { backlogIds: [id as number] }),
        );
      }
      expect(runsInRange(runs, null, [])).toEqual([]);
      expect(runsInRange(runs, null, [backlogs[0].id as number]).length).toBeLessThan(runs.length);
    }));

  describe('under the meter', () => {
    const reads = (sources: string[], table: string): string[] =>
      sources.filter((source) => new RegExp(`\\b(FROM|JOIN)\\s+["\`]?${table}["\`]?\\b`, 'i').test(source));
    // The statement that selects the runs' own kept figures, one row per run.
    const runRows = (sources: string[]): string[] => sources.filter((source) => /\bsubtasks_usd AS\b/.test(source));

    async function measured(app: App, meter: DatabaseMeter, range: OverviewRange) {
      const rows = app.get(RunListRows);
      const view = (await rows.read()).view;
      const service = overviewOn(app);
      try {
        return await meter.measure(() => service.answer(view, range, WARSAW));
      } finally {
        await backgroundWork.settled();
      }
    }

    it('reads only kept numbers: the quarter rows, the totals and one row per run, and the statements stay fixed as runs grow', () =>
      withApp(async (app) => {
        await seedFixture(app);
        const meter = meterDatabase(app.get(DataSource));
        await overviewOf(app, 'day');
        const before = await measured(app, meter, 'day');
        // Open runs of last month outside the day: more rows, the same statements.
        const data = app.get(DataSource);
        for (let index = 0; index < 20; index += 1) {
          const run = await seedRun(data, { key: `old-${index}`, createdAt: '2026-09-01T09:00:00.000Z' });
          await spend(app, run, 1, '2026-09-01T10:00:00.000Z');
        }
        // More backlogs, each with a milestone and a repository: the backlog facts are read in the same statements.
        for (const name of ['blog', 'docs']) await seedMilestone(app, { name });
        // A write before the earliest quarter makes the next read find the earliest again, once.
        await overviewOf(app, 'day');
        const after = await measured(app, meter, 'day');

        for (const { sources } of [before, after]) {
          for (const table of ['step_stats', 'agent_exchanges', 'loop_events', 'backlog_turns', 'documents']) {
            expect(reads(sources, table)).toEqual([]);
          }
          expect(reads(sources, 'figure_quarters').length).toBeGreaterThan(0);
          // The held backlog facts' (every run): one statement. The range's runs, the block costs' and the all-time facts' are taken from the held rows.
          expect(runRows(sources)).toHaveLength(1);
        }
        expect(after.statements).toBe(before.statements);
        expect(after.result.period.usd).toBe(before.result.period.usd);
      }));

    it('reads the same statements for the week and for all time', () =>
      withApp(async (app) => {
        await seedFixture(app);
        const meter = meterDatabase(app.get(DataSource));
        await overviewOf(app, 'day');
        const day = await measured(app, meter, 'day');
        const week = await measured(app, meter, 'week');
        const all = await measured(app, meter, 'all');

        expect(week.statements).toBe(day.statements);
        // All time reads the milestones' cost from the kept totals and needs no second read of the quarter rows.
        expect(all.statements).toBeLessThanOrEqual(day.statements);
      }));
  });
});

describe('OverviewController', () => {
  function controller(): OverviewController {
    const answered: string[] = [];
    return new OverviewController(
      { read: async () => ({ view: { runs: [] } }) } as unknown as RunListRows,
      {
        answer: async (_view: unknown, range: string, tz: number) => {
          answered.push(`${range}|${tz}`);
          return { range } as unknown as OverviewView;
        },
      } as never,
    );
  }

  it('answers the range and the offset it is given', async () => {
    expect(await controller().answer({ range: 'week', tz: 0 })).toMatchObject({ range: 'week' });
  });
});

describe('GET /overview', () => {
  it.each(['day', 'week'] as const)(
    'answers the %s range in its own request operation, inside the page budget, with no finding',
    async (range) => {
      const app = await createTestApp();
      try {
        app.clock.advance(NOW - app.clock.now());
        await seedFixture(app.app);
        const { cookie } = await app.sessionCookie('test-admin');
        const get = () => fetch(`${app.url}/overview?range=${range}&tz=${WARSAW}`, { headers: { cookie } });
        await get();

        const ended = operationEnded('GET /overview');
        const counted = await countQueries(app.app, async () => {
          const answer = await get();
          return { answer, report: await ended };
        });

        const shown = (await counted.result.answer.json()) as OverviewView;
        expect(shown.period.usd).toBeGreaterThan(0);
        expect(counted.result.report.statements.length).toBeLessThanOrEqual(15);
        expect(counted.findings).toEqual([]);
      } finally {
        await app.close();
      }
    },
  );
});
