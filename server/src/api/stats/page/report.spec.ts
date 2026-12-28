import { DataSource } from 'typeorm';
import type { ServerStallKind } from '../../../contract/states/server-stall';
import type { StatsFigure, StatsRangeWord } from '../../../contract/views/stats';
import { AppConfig } from '../../../config/env/env';
import { Clock } from '../../../core/clock';
import type { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { CheckoutRepository } from '../../../history/accounts/checkout.repository';
import { CheckCommandRepository } from '../../../history/commands/check-command.repository';
import { RunEntity } from '../../../history/entities';
import { FigureReads } from '../../../history/kept-figures/figure-reads';
import type { CountedStatement } from '../../../history/database/query-count';
import { PLANNER_STEP } from '../../../contract/steps/steps';
import { addToQuarter, LIMIT_VISIT, limitKey, NO_SPLIT } from '../../../history/kept-figures/figure-writes';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { run } from '../../../history/stats/page/page.spec-helpers';
import { StatsPageRepository } from '../../../history/stats/page/repository';
import { StatsRepository } from '../../../history/stats/stats.repository';
import { ServerStallEntity } from '../../../history/waits/server-stall.entities';
import { measureStatements } from '../../../testing/query-count.spec-helpers';
import { keptBucketsOf, totalOf } from '../counting';
import { CheckNames } from './check-names';
import { StatsPageReport } from './report';

/** Now: 5 November 2026 at noon UTC, which is 17:30 in India. */
const NOW = Date.parse('2026-11-05T12:00:00.000Z');
const UTC = 0;
/** Minutes behind UTC of India (UTC+5:30). */
const INDIA = -330;

const STALL = {
  durationMs: 1000,
  kind: 'server-blocked' as const,
  runningAgents: 0,
  runningChecks: 0,
  runningSetups: 0,
  cpuPercent: 0,
  memoryBytes: 0,
};

/** The reasons and CI counts of the return of 5 November, as the quarter rows keep them. */
const RETURNS = {
  reasons: {
    [JSON.stringify(['implement', 'required checks failed'])]: 2,
    [JSON.stringify(['implement', 'required checks failed', 'npm test'])]: 2,
    [JSON.stringify(['review', 'review_quality'])]: 1,
    [JSON.stringify(['pipeline', 'pipeline failed'])]: 2,
  },
  ciReturns: { only: 1, withChecks: 1, 'job:build': 2 },
};

/**
 * The fixed history, in UTC. A task is a run without parts, or a part of an epic; an epic is a run with parts. The runs
 * start on 20 August (the first run), 1 October, 24 and 25 October, 4 and 5 November. Quarter spend and stalls are written
 * beside them. Every expected figure in the specs is worked out from this history by hand.
 */
async function seedHistory(data: DataSource): Promise<void> {
  const runs = data.getRepository(RunEntity);
  await runs.save(run('ancient', '2026-08-20T12:00:00.000Z'));
  await runs.save(run('first', '2026-10-01T12:00:00.000Z', { spentUsd: 1, activeMs: 500 }));
  await runs.save(run('prev7', '2026-10-25T12:00:00.000Z', { spentUsd: 5, activeMs: 4000, returns: 1 }));
  const prev7Epic = await runs.save(
    run('prev7-epic', '2026-10-24T09:00:00.000Z', { spentUsd: 2, subtasksUsd: 3, doneAt: '2026-10-24T11:00:00.000Z' }),
  );
  await runs.save(
    run('prev7-part', '2026-10-24T09:30:00.000Z', { parentRunId: prev7Epic.id, spentUsd: 3, activeMs: 1000 }),
  );
  await runs.save(run('yesterday-run', '2026-11-04T15:00:00.000Z', { spentUsd: 3, activeMs: 2000 }));
  const yesterdayEpic = await runs.save(
    run('yesterday-epic', '2026-11-04T08:00:00.000Z', {
      spentUsd: 1,
      subtasksUsd: 5,
      returns: 1,
      doneAt: '2026-11-04T10:00:00.000Z',
    }),
  );
  await runs.save(
    run('yesterday-part', '2026-11-04T08:30:00.000Z', { parentRunId: yesterdayEpic.id, spentUsd: 5, activeMs: 1000 }),
  );
  await runs.save(
    run('yesterday-skip', '2026-11-04T09:00:00.000Z', { parentRunId: yesterdayEpic.id, mergeOutcome: null }),
  );
  await runs.save(run('today-task', '2026-11-05T09:00:00.000Z', { spentUsd: 2, activeMs: 1000 }));
  await runs.save(
    run('today-task-2', '2026-11-05T10:00:00.000Z', { spentUsd: 4, returns: 2, activeMs: 3000, title: 'Dearest run' }),
  );
  await runs.save(
    run('today-running', '2026-11-05T11:00:00.000Z', {
      status: 'running',
      state: 'running',
      spentUsd: 1,
      mergeOutcome: null,
    }),
  );
  const stalls = data.getRepository(ServerStallEntity);
  for (const startedAt of [
    '2026-08-15T10:00:00.000Z',
    '2026-10-02T10:00:00.000Z',
    '2026-10-26T10:00:00.000Z',
    '2026-11-04T19:00:00.000Z',
    '2026-11-05T06:00:00.000Z',
  ]) {
    await stalls.save({ ...STALL, startedAt });
  }
  await data.transaction(async (manager) => {
    for (const [at, usd] of [
      ['2026-10-01T12:10:00.000Z', 1],
      ['2026-10-24T09:10:00.000Z', 5],
      ['2026-10-25T12:10:00.000Z', 5],
      ['2026-11-04T08:10:00.000Z', 6],
      ['2026-11-04T15:30:00.000Z', 3],
      ['2026-11-05T09:10:00.000Z', 2],
      ['2026-11-05T10:30:00.000Z', 4],
      ['2026-11-05T11:10:00.000Z', 1],
    ] as const) {
      await addToQuarter(manager, at, NO_SPLIT, { usd, agentMsOfAgents: usd * 1000 });
    }
    await addToQuarter(manager, '2026-11-05T10:30:00.000Z', NO_SPLIT, RETURNS);
  });
}

/** A history that starts on 1 October: the period before 30 days starts before its first run. */
async function seedLateStart(data: DataSource): Promise<void> {
  await data.getRepository(RunEntity).save(run('first', '2026-10-01T12:00:00.000Z', { spentUsd: 1, activeMs: 500 }));
  await data.transaction((manager) => addToQuarter(manager, '2026-10-01T12:10:00.000Z', NO_SPLIT, { usd: 1 }));
}

/** A database with a history, its clock at NOW, and the page's reads as the report takes them. */
async function fixture(seed: (data: DataSource) => Promise<void> = seedHistory) {
  const db = await repositoryDatabase();
  await seed(db.app.get(DataSource));
  db.app.get<FakeClock>(Clock).advance(NOW - db.app.get(Clock).now());
  const report = new StatsPageReport(
    db.app.get(FigureReads),
    db.app.get(StatsPageRepository),
    db.app.get(StatsRepository),
    new CheckNames(db.app.get(CheckCommandRepository), db.app.get(CheckoutRepository), db.app.get(AppConfig)),
    db.app.get(Clock),
  );
  return { db, report };
}

type Pair = [number | null, number | null];

/** Each figure as [value, previous], per range and time zone (`range:offset`). */
const FIGURES: Record<string, Record<StatsFigure, Pair>> = {
  '1d:0': {
    spent: [7, 9],
    tasks: [2, 2],
    epics: [0, 1],
    'task-cost': [3, 4],
    'task-time': [2000, 1500],
    'first-try': [0.5, 1],
    stalls: [1, 1],
  },
  '1d:-330': {
    spent: [7, 9],
    tasks: [2, 2],
    epics: [0, 1],
    'task-cost': [3, 4],
    'task-time': [2000, 1500],
    'first-try': [0.5, 1],
    stalls: [2, 0],
  },
  '7d:0': {
    spent: [16, 10],
    tasks: [4, 2],
    epics: [1, 1],
    'task-cost': [3.5, 4],
    'task-time': [1500, 2500],
    'first-try': [0.75, 0.5],
    stalls: [2, 1],
  },
  '7d:-330': {
    spent: [16, 10],
    tasks: [4, 2],
    epics: [1, 1],
    'task-cost': [3.5, 4],
    'task-time': [1500, 2500],
    'first-try': [0.75, 0.5],
    stalls: [2, 1],
  },
  '30d:0': {
    spent: [26, 1],
    tasks: [6, 1],
    epics: [2, 0],
    'task-cost': [3.5, 1],
    'task-time': [1500, 500],
    'first-try': [4 / 6, 1],
    stalls: [3, 1],
  },
  '30d:-330': {
    spent: [26, 1],
    tasks: [6, 1],
    epics: [2, 0],
    'task-cost': [3.5, 1],
    'task-time': [1500, 500],
    'first-try': [4 / 6, 1],
    stalls: [3, 1],
  },
  'all:0': {
    spent: [27, null],
    tasks: [8, null],
    epics: [2, null],
    'task-cost': [3, null],
    'task-time': [1000, null],
    'first-try': [0.75, null],
    stalls: [5, null],
  },
  'all:-330': {
    spent: [27, null],
    tasks: [8, null],
    epics: [2, null],
    'task-cost': [3, null],
    'task-time': [1000, null],
    'first-try': [0.75, null],
    stalls: [5, null],
  },
};

/** The figures of the page, shaped as the expected table: a value and a previous value for each figure. */
function figuresAsPairs(page: { figures: Record<StatsFigure, { value: number | null; previous: number | null }> }) {
  return Object.fromEntries(
    Object.entries(page.figures).map(([name, { value, previous }]) => [name, [value, previous]]),
  );
}

/** The part of a unit: its count of each outcome and its averages, medians and shares. */
type UnitTable = Record<string, number | null>;

const TASKS: Record<StatsRangeWord, UnitTable> = {
  '1d': {
    finished: 2,
    active: 1,
    failed: 0,
    averageUsd: 3,
    medianUsd: 3,
    medianMs: 2000,
    back: 1,
    medianReturns: 1,
    firstTry: 0.5,
  },
  '7d': {
    finished: 4,
    active: 1,
    failed: 0,
    averageUsd: 3.5,
    medianUsd: 3.5,
    medianMs: 1500,
    back: 1,
    medianReturns: 0,
    firstTry: 0.75,
  },
  '30d': {
    finished: 6,
    active: 1,
    failed: 0,
    averageUsd: 22 / 6,
    medianUsd: 3.5,
    medianMs: 1500,
    back: 2,
    medianReturns: 0,
    firstTry: 4 / 6,
  },
  all: {
    finished: 8,
    active: 1,
    failed: 0,
    averageUsd: 23 / 8,
    medianUsd: 3,
    medianMs: 1000,
    back: 2,
    medianReturns: 0,
    firstTry: 0.75,
  },
};

const EPICS_ALL_TIME_AND_30D: UnitTable = {
  finished: 2,
  active: 0,
  failed: 0,
  averageUsd: 5.5,
  medianUsd: 5.5,
  medianMs: 7200000,
  back: 1,
  // The returns of the two epics are 0 and 1: their median is 0.5, which the page rounds half up to 1.
  medianReturns: 1,
  firstTry: 0.5,
};

const EPICS: Record<StatsRangeWord, UnitTable> = {
  '1d': {
    finished: 0,
    active: 0,
    failed: 0,
    averageUsd: null,
    medianUsd: null,
    medianMs: null,
    back: 0,
    medianReturns: null,
    firstTry: null,
  },
  '7d': {
    finished: 1,
    active: 0,
    failed: 0,
    averageUsd: 6,
    medianUsd: 6,
    medianMs: 7200000,
    back: 1,
    medianReturns: 1,
    firstTry: 0,
  },
  '30d': EPICS_ALL_TIME_AND_30D,
  all: EPICS_ALL_TIME_AND_30D,
};

/** The counted runs: the run count with its split, the merges, the median time, the agents' time and the limits. */
const RUNS: Record<StatsRangeWord, UnitTable> = {
  '1d': { total: 3, done: 2, active: 1, failed: 0, merged: 2, doneUsd: 3.5, medianMs: 2000, agentMs: 7000, limits: 0 },
  '7d': { total: 5, done: 4, active: 1, failed: 0, merged: 4, doneUsd: 4, medianMs: 2000, agentMs: 16000, limits: 0 },
  '30d': {
    total: 7,
    done: 6,
    active: 1,
    failed: 0,
    merged: 6,
    doneUsd: 26 / 6,
    medianMs: 2500,
    agentMs: 26000,
    limits: 0,
  },
  all: {
    total: 9,
    done: 8,
    active: 1,
    failed: 0,
    merged: 8,
    doneUsd: 27 / 8,
    medianMs: 2000,
    agentMs: 27000,
    limits: 0,
  },
};

const CAME_BACK: Record<StatsRangeWord, number[]> = {
  '1d': [2, 0, 1, 0, 0],
  '7d': [3, 1, 1, 0, 0],
  '30d': [4, 2, 1, 0, 0],
  all: [6, 2, 1, 0, 0],
};

/** The dearest unit of each range: an epic when one finished, else the dearest run. */
const DEAREST: Record<StatsRangeWord, object> = {
  '1d': { kind: 'run', key: 'today-task-2', title: 'Dearest run', usd: 4, tasks: 0, ms: 3000, returns: 2 },
  '7d': { kind: 'epic', key: 'yesterday-epic', title: 'yesterday-epic', usd: 6, tasks: 1, ms: 7200000, returns: 1 },
  '30d': { kind: 'epic', key: 'yesterday-epic', title: 'yesterday-epic', usd: 6, tasks: 1, ms: 7200000, returns: 1 },
  all: { kind: 'epic', key: 'yesterday-epic', title: 'yesterday-epic', usd: 6, tasks: 1, ms: 7200000, returns: 1 },
};

const ROWS: Record<StatsRangeWord, { total: number; first: string }> = {
  '1d': { total: 3, first: 'today-task-2' },
  '7d': { total: 5, first: 'yesterday-epic' },
  '30d': { total: 7, first: 'yesterday-epic' },
  all: { total: 9, first: 'yesterday-epic' },
};

const PARTS = [
  ['1d', UTC],
  ['1d', INDIA],
  ['7d', UTC],
  ['7d', INDIA],
  ['30d', UTC],
  ['30d', INDIA],
  ['all', UTC],
  ['all', INDIA],
] as const;

/** Each value of a table is the page's value; an absent value is null. */
function expectTable(actual: object, expected: UnitTable): void {
  for (const [name, value] of Object.entries(expected)) {
    const found = (actual as Record<string, number | null>)[name];
    if (value === null) expect(found).toBeNull();
    else expect(found).toBeCloseTo(value, 6);
  }
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** The fixed history with one more write on top of it, so the expected numbers of the other cases hold. */
function onTopOf(extra: (data: DataSource) => Promise<void>): (data: DataSource) => Promise<void> {
  return async (data) => {
    await seedHistory(data);
    await extra(data);
  };
}

/** The fixed history with one stall more, of the kind and at the time given. */
const stallOn = (kind: ServerStallKind, startedAt: string) =>
  onTopOf(async (data) => {
    await data.getRepository(ServerStallEntity).save({ ...STALL, kind, startedAt });
  });

describe('StatsPageReport', () => {
  it.each(PARTS)('gives every figure and its previous figure of %s in time zone %i', async (range, tz) => {
    const { db, report } = await fixture();
    try {
      const page = await report.report({ range, tz });

      expect(figuresAsPairs(page)).toEqual(FIGURES[`${range}:${tz}`]);
    } finally {
      await db.close();
    }
  });

  it.each(PARTS)('gives the tasks, the epics, the runs and the money of %s in time zone %i', async (range, tz) => {
    const { db, report } = await fixture();
    try {
      const page = await report.report({ range, tz });

      expectTable(page.tasks, TASKS[range]);
      expectTable(page.epics, EPICS[range]);
      expectTable(page.runs, RUNS[range]);
      expect(page.money.work.code).toBeCloseTo(page.figures.spent.value ?? 0, 6);
      expect(page.money.work).toEqual({ reviewers: 0, code: page.money.work.code, planning: 0, backlogPlanner: 0 });
      expect(page.cameBack).toEqual(CAME_BACK[range]);
    } finally {
      await db.close();
    }
  });

  it.each(PARTS)('gives the back, the dearest unit and the rows of %s in time zone %i', async (range, tz) => {
    const { db, report } = await fixture();
    try {
      const page = await report.report({ range, tz });

      expect(page.dearest).toEqual(DEAREST[range]);
      expect(page.rows.total).toBe(ROWS[range].total);
      expect(page.rows.rows[0].key).toBe(ROWS[range].first);
      expect(page.back.checks).toEqual([{ name: 'npm test', count: 2 }]);
      expect(page.back.ci).toEqual([{ name: 'build', count: 2 }]);
      expect(page.back.ciPassedChecks).toBe(1);
      const who = Object.fromEntries(page.back.who.map((source) => [source.name, source]));
      expect(who.Checks).toMatchObject({ count: 2, retired: false, top: { name: 'npm test', count: 2 } });
      expect(who.CI).toMatchObject({ count: 2, top: { name: 'build', count: 2 } });
      expect(who.quality).toMatchObject({ count: 1, retired: true, top: null });
    } finally {
      await db.close();
    }
  });

  it('gives the buckets of the hours of 1 day in each time zone', async () => {
    const utc = await fixture();
    const india = await fixture();
    try {
      const day = await utc.report.report({ range: '1d', tz: UTC });
      expect(day.unit).toBe('hour');
      expect(day.buckets.keys).toHaveLength(24);
      expect(day.buckets.spent[9]).toBeCloseTo(2);
      expect(day.buckets.spent[10]).toBeCloseTo(4);
      expect(day.buckets.spent[11]).toBeCloseTo(1);
      expect(day.buckets.tasks[9]).toBe(1);
      expect(day.buckets.tasks[10]).toBe(1);
      expect(day.buckets.taskCost[9]).toBeCloseTo(2);
      expect(day.buckets.taskCost[10]).toBeCloseTo(4);
      expect(day.buckets.taskTime[9]).toBeCloseTo(1000);
      expect(day.buckets.taskTime[10]).toBeCloseTo(3000);
      expect(day.buckets.firstTry[9]).toBe(1);
      expect(day.buckets.firstTry[10]).toBe(0);
      expect(day.buckets.stalls[6]).toBe(1);
      expect(day.busiest).toEqual({ key: '10', usd: 4 });

      const indian = await india.report.report({ range: '1d', tz: INDIA });
      expect(indian.buckets.spent[14]).toBeCloseTo(2);
      expect(indian.buckets.spent[16]).toBeCloseTo(5);
      expect(indian.buckets.tasks[14]).toBe(1);
      expect(indian.buckets.tasks[15]).toBe(1);
      expect(indian.buckets.taskCost[15]).toBeCloseTo(4);
      expect(indian.buckets.firstTry[14]).toBe(1);
      expect(indian.buckets.stalls[0]).toBe(1);
      expect(indian.buckets.stalls[11]).toBe(1);
      expect(indian.busiest).toEqual({ key: '16', usd: 5 });
    } finally {
      await utc.db.close();
      await india.db.close();
    }
  });

  it('gives the days of 7 days, and of the days before 30 days, with their values', async () => {
    const { db, report } = await fixture();
    try {
      const week = await report.report({ range: '7d', tz: UTC });

      expect(week.buckets.keys).toEqual([
        '2026-10-30',
        '2026-10-31',
        '2026-11-01',
        '2026-11-02',
        '2026-11-03',
        '2026-11-04',
        '2026-11-05',
      ]);
      expect(week.buckets.spent).toEqual([0, 0, 0, 0, 0, 9, 7]);
      expect(week.buckets.tasks).toEqual([0, 0, 0, 0, 0, 2, 2]);
      expect(week.buckets.epics).toEqual([0, 0, 0, 0, 0, 1, 0]);
      expect(week.buckets.taskCost).toEqual([null, null, null, null, null, 4, 3]);
      expect(week.buckets.taskTime).toEqual([null, null, null, null, null, 1500, 2000]);
      expect(week.buckets.firstTry).toEqual([null, null, null, null, null, 1, 0.5]);
      expect(week.buckets.stalls).toEqual([0, 0, 0, 0, 0, 1, 1]);

      const month = await report.report({ range: '30d', tz: UTC });
      expect(month.buckets.keys).toHaveLength(30);
      expect(month.buckets.keys[17]).toBe('2026-10-24');
      expect(month.buckets.taskCost[17]).toBeCloseTo(3);
      expect(month.buckets.taskCost[18]).toBeCloseTo(5);
      expect(month.buckets.taskCost[28]).toBeCloseTo(4);
      expect(month.buckets.taskCost[29]).toBeCloseTo(3);
    } finally {
      await db.close();
    }
  });

  it('puts a stall of India time on the local day it fell on', async () => {
    const { db, report } = await fixture();
    try {
      const week = await report.report({ range: '7d', tz: INDIA });

      expect(week.buckets.stalls).toEqual([0, 0, 0, 0, 0, 0, 2]);
    } finally {
      await db.close();
    }
  });

  it('counts every stall of all time, with a stall before the first run in its first day', async () => {
    const { db, report } = await fixture();
    try {
      const everything = await report.report({ range: 'all', tz: UTC });

      expect(everything.buckets.keys[0]).toBe('2026-08-15');
      expect(everything.buckets.keys).toHaveLength(83);
      expect(everything.buckets.stalls[0]).toBe(1);
      expect(sum(everything.buckets.stalls)).toBe(everything.figures.stalls.value);
      expect(everything.buckets.stalls[81]).toBe(1);
      expect(everything.buckets.stalls[82]).toBe(1);
    } finally {
      await db.close();
    }
  });

  it('gives the days and hours of each range summing to their totals, in UTC and in India time', async () => {
    for (const tz of [UTC, INDIA]) {
      for (const range of ['1d', '7d', '30d', 'all'] as const) {
        const { db, report } = await fixture();
        try {
          const page = await report.report({ range, tz });
          const { buckets, figures } = page;

          expect(sum(buckets.spent)).toBeCloseTo(figures.spent.value ?? 0);
          expect(sum(buckets.tasks)).toBe(page.tasks.finished);
          expect(sum(buckets.epics)).toBe(page.epics.finished);
          expect(sum(buckets.stalls)).toBe(figures.stalls.value);
        } finally {
          await db.close();
        }
      }
    }
  });

  it('gives the spend of the page equal to the kept totals of its quarter rows', async () => {
    const { db, report } = await fixture();
    try {
      const page = await report.report({ range: '30d', tz: UTC });
      const quarters = await db.app.get(FigureReads).quarters({ from: '2026-10-07', tzOffset: UTC, unit: 'day' });
      const kept = totalOf(keptBucketsOf(quarters, { from: '2026-10-07', to: '2026-11-05', unit: 'day' }));

      expect(page.figures.spent.value).toBeCloseTo(kept.usd);
    } finally {
      await db.close();
    }
  });

  it('compares a period whose period before starts after the first run, and nothing before the first run', async () => {
    const { db, report } = await fixture();
    const late = await fixture(seedLateStart);
    try {
      expect((await report.report({ range: 'all', tz: UTC })).compared).toBe(false);
      expect((await report.report({ range: '30d', tz: UTC })).compared).toBe(true);
      expect((await late.report.report({ range: '7d', tz: UTC })).compared).toBe(true);
      const beforeFirstRun = await late.report.report({ range: '30d', tz: UTC });
      expect(beforeFirstRun.compared).toBe(false);
      expect(beforeFirstRun.figures.spent.previous).toBeNull();
      expect(beforeFirstRun.figures.tasks.previous).toBeNull();
    } finally {
      await db.close();
      await late.db.close();
    }
  });

  it('sends no query twice and the same number of queries with more rows', async () => {
    const small = await fixture();
    const large = await fixture();
    try {
      const data = large.db.app.get(DataSource);
      await data.transaction(async (manager) => {
        for (let minute = 0; minute < 40; minute += 1) {
          await addToQuarter(manager, `2026-11-05T11:${String(minute).padStart(2, '0')}:00.000Z`, NO_SPLIT, { usd: 1 });
        }
      });
      const measureCold = (fixed: Awaited<ReturnType<typeof fixture>>) =>
        measureStatements(fixed.db.app.get(DataSource), () => fixed.report.report({ range: '30d', tz: UTC }));
      const few = await measureCold(small);
      const many = await measureCold(large);
      const sent = (counted: CountedStatement[]) =>
        counted.map((statement) => JSON.stringify([statement.text, statement.values]));

      expect(many.counted.length).toBe(few.counted.length);
      expect(new Set(sent(few.counted)).size).toBe(few.counted.length);
    } finally {
      await small.db.close();
      await large.db.close();
    }
  });

  it.each(['server-blocked', 'host-paused'] as const)(
    'counts a %s stall in the stalls like any other',
    async (kind) => {
      const { db, report } = await fixture(stallOn(kind, '2026-11-05T07:00:00.000Z'));
      try {
        const day = await report.report({ range: '1d', tz: UTC });

        expect(day.figures.stalls.value).toBe(2);
        expect(day.buckets.stalls[7]).toBe(1);
      } finally {
        await db.close();
      }
    },
  );

  it('counts a visit that ended at the runtime limit in the limits of the window', async () => {
    const limit = { [limitKey(LIMIT_VISIT.status, LIMIT_VISIT.killReason)]: 1 };
    const { db, report } = await fixture(
      onTopOf((data) =>
        data.transaction((manager) => addToQuarter(manager, '2026-11-05T10:45:00.000Z', NO_SPLIT, { limits: limit })),
      ),
    );
    try {
      const day = await report.report({ range: '1d', tz: UTC });

      expect(day.runs.limits).toBe(1);
    } finally {
      await db.close();
    }
  });

  it('counts spend with no visit and no agent time in the spend, and not in the agents time', async () => {
    const { db, report } = await fixture(
      onTopOf((data) =>
        data.transaction((manager) => addToQuarter(manager, '2026-11-05T11:30:00.000Z', NO_SPLIT, { usd: 3 })),
      ),
    );
    try {
      const day = await report.report({ range: '1d', tz: UTC });

      expect(day.figures.spent.value).toBeCloseTo(10);
      expect(day.buckets.spent[11]).toBeCloseTo(4);
      expect(day.runs.agentMs).toBe(7000);
    } finally {
      await db.close();
    }
  });

  it("keeps a skipped subtask's spend in its epic's cost and in the spend", async () => {
    const { db, report } = await fixture(
      onTopOf(async (data) => {
        const runs = data.getRepository(RunEntity);
        const epic = await runs.findOneByOrFail({ key: 'yesterday-epic' });
        await runs.save(
          run('yesterday-skip-spend', '2026-11-04T09:30:00.000Z', {
            parentRunId: epic.id,
            mergeOutcome: null,
            spentUsd: 4,
          }),
        );
        await runs.update(epic.id, { subtasksUsd: 9 });
        await data.transaction((manager) => addToQuarter(manager, '2026-11-04T09:40:00.000Z', NO_SPLIT, { usd: 4 }));
      }),
    );
    try {
      const month = await report.report({ range: '30d', tz: UTC });

      expect(month.figures.spent.value).toBeCloseTo(30);
      expect(month.tasks.finished).toBe(6);
      expect(month.epics.averageUsd).toBeCloseTo(7.5);
      expect(month.dearest).toMatchObject({ kind: 'epic', key: 'yesterday-epic', usd: 10 });
    } finally {
      await db.close();
    }
  });

  it('counts a backlog planner turn in the spend, its hour and the planner money, and in no task or epic', async () => {
    const { db, report } = await fixture(
      onTopOf((data) =>
        data.transaction((manager) =>
          addToQuarter(manager, '2026-11-05T11:40:00.000Z', { ...NO_SPLIT, step: PLANNER_STEP }, { usd: 3 }),
        ),
      ),
    );
    try {
      const day = await report.report({ range: '1d', tz: UTC });

      expect(day.figures.spent.value).toBeCloseTo(10);
      expect(day.buckets.spent[11]).toBeCloseTo(4);
      expect(day.money.work.backlogPlanner).toBeCloseTo(3);
      expect(day.tasks.finished).toBe(2);
      expect(day.buckets.tasks[11]).toBe(0);
      expect(day.epics.finished).toBe(0);
    } finally {
      await db.close();
    }
  });

  it('starts the all-time buckets at a backlog planner turn before the first run', async () => {
    const { db, report } = await fixture(
      onTopOf((data) =>
        data.transaction((manager) =>
          addToQuarter(manager, '2026-08-10T12:00:00.000Z', { ...NO_SPLIT, step: PLANNER_STEP }, { usd: 2 }),
        ),
      ),
    );
    try {
      const everything = await report.report({ range: 'all', tz: UTC });

      expect(everything.buckets.keys[0]).toBe('2026-08-10');
      expect(everything.buckets.keys).toHaveLength(88);
      expect(everything.buckets.spent[0]).toBeCloseTo(2);
      expect(everything.figures.spent.value).toBeCloseTo(29);
    } finally {
      await db.close();
    }
  });

  it('gives one day and a null task cost for an empty database', async () => {
    const { db, report } = await fixture(() => Promise.resolve());
    try {
      const everything = await report.report({ range: 'all', tz: UTC });

      expect(everything.buckets.keys).toHaveLength(1);
      expect(everything.tasks.finished).toBe(0);
      expect(everything.figures['task-cost'].value).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('titles a run with no title and no requirements by the first line of its prompt', async () => {
    const { db, report } = await fixture(async (data) => {
      await data.getRepository(RunEntity).save(
        run('untitled', '2026-11-05T09:00:00.000Z', {
          prompt: 'Fix the login bug\nThe details follow.',
          spentUsd: 1,
        }),
      );
    });
    try {
      const day = await report.report({ range: '1d', tz: UTC });

      expect(day.rows.rows[0].title).toBe('Fix the login bug');
    } finally {
      await db.close();
    }
  });
});
