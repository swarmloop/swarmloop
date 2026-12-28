import type { StatsFigure, StatsPage, StatsRangeWord, StatsRows, StatsRowsQuery } from '@contract/views/stats';
import { ONE_DAY_ROWS, PERIOD_30_DAYS_ROWS } from './stats-page-rows';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The keys of `count` local days from `from`, `YYYY-MM-DD`. */
function dayKeys(from: string, count: number): string[] {
  const start = Date.parse(`${from}T00:00:00Z`);
  return Array.from({ length: count }, (_, index) => new Date(start + index * 24 * HOUR_MS).toISOString().slice(0, 10));
}

/** The 24 hour keys of a day, `00` to `23`. */
const HOUR_KEYS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0'));

/** One value per hour key, `fill` for the hours not listed. */
function byHour<T>(values: Record<string, T>, fill: T): T[] {
  return HOUR_KEYS.map((hour) => values[hour] ?? fill);
}

/**
 * The hours of today, read off the 1-day picture: spend, tasks, and the tasks' cost, time and first try by the hour they
 * started. The page has no finished epic and no stall, so those buckets are zero.
 */
const ONE_DAY_BUCKETS: StatsPage['buckets'] = {
  keys: HOUR_KEYS,
  spent: byHour({ '00': 27, '01': 20, '02': 12, '03': 9, '07': 4, '08': 6, '09': 8 }, 0),
  tasks: byHour({ '01': 2, '02': 2, '03': 1, '07': 1, '08': 1, '09': 2 }, 0),
  epics: byHour({}, 0),
  taskCost: byHour<number | null>({ '01': 3.77, '02': 4.1, '03': 3.2, '07': 2.9, '08': 4.4, '09': 3.8 }, null),
  taskTime: byHour<number | null>(
    {
      '01': 37 * MINUTE_MS,
      '02': 27 * MINUTE_MS,
      '03': 27 * MINUTE_MS,
      '07': 3 * MINUTE_MS,
      '08': 9 * MINUTE_MS,
      '09': 23 * MINUTE_MS,
    },
    null,
  ),
  firstTry: byHour<number | null>({ '01': 0.5, '02': 1, '03': 1, '07': 1, '08': 1, '09': 0.5 }, null),
  stalls: byHour({}, 0),
};

/** Spend of the 30 days from 28 Nov to 27 Dec, read off the approved picture. */
const SPEND_30_DAYS = [
  230, 200, 240, 170, 40, 140, 170, 0, 30, 310, 140, 210, 210, 290, 390, 380, 280, 30, 80, 330, 330, 140, 140, 210, 660,
  760, 857, 730, 810, 70,
];

/**
 * The buckets that the picture shows only as bars are derived from the spend, so one fixture keeps every array at the
 * length of its keys. Each value is plausible; the picture gives no exact count for it.
 */
function derivedBuckets(spent: number[]) {
  return {
    spent,
    tasks: spent.map((usd) => Math.round(usd / 12)),
    epics: spent.map((usd) => (usd > 600 ? 3 : 1)),
    taskCost: spent.map((usd) => (usd === 0 ? null : 3 + usd / 400)),
    taskTime: spent.map((usd) => (usd === 0 ? null : 1.2 * HOUR_MS)),
    firstTry: spent.map((usd) => (usd === 0 ? null : 0.3 + (usd % 7) / 100)),
    stalls: spent.map((usd) => Math.round(usd / 25)),
  };
}

/** The 30-day picture of the Stats page, `30d` by default, with its period before. */
export const STATS_PAGE_30_DAYS: StatsPage = {
  range: '30d',
  from: '2026-11-28',
  to: '2026-12-27',
  unit: 'day',
  compared: true,
  figures: {
    spent: { value: 7942, previous: 5658 },
    tasks: { value: 755, previous: 662 },
    epics: { value: 52, previous: 62 },
    'task-cost': { value: 4.65, previous: 3.16 },
    'task-time': { value: 72 * MINUTE_MS, previous: 59 * MINUTE_MS },
    'first-try': { value: 0.34, previous: 0.29 },
    stalls: { value: 1726, previous: 299 },
  },
  buckets: { keys: dayKeys('2026-11-28', 30), ...derivedBuckets(SPEND_30_DAYS) },
  tasks: {
    finished: 755,
    active: 16,
    failed: 0,
    averageUsd: 7.21,
    medianUsd: 4.65,
    medianMs: 72 * MINUTE_MS,
    back: 502,
    medianReturns: 1,
    firstTry: 0.34,
  },
  epics: {
    finished: 52,
    active: 2,
    failed: 0,
    averageUsd: 99,
    medianUsd: 84,
    medianMs: 11 * HOUR_MS,
    back: 51,
    medianReturns: 15,
    firstTry: 0.02,
  },
  runs: {
    total: 362,
    done: 355,
    active: 7,
    failed: 0,
    merged: 342,
    doneUsd: 22.37,
    medianMs: 68 * MINUTE_MS,
    agentMs: 877 * HOUR_MS,
    limits: 7,
  },
  money: {
    work: { reviewers: 2100, code: 3000, planning: 2264, backlogPlanner: 578 },
    step: [
      { name: 'implement', usd: 1419 },
      { name: 'plan', usd: 1319 },
      { name: 'code-review-requirements', usd: 1025 },
      { name: 'code-review-code', usd: 959 },
      { name: 'code-review-behavior', usd: 941 },
      { name: 'research', usd: 619 },
      { name: 'Backlog planner', usd: 578 },
      { name: 'merge-request', usd: 413 },
      { name: 'plan-improve', usd: 300 },
      { name: 'code-review', usd: 183 },
      { name: 'implement-improve', usd: 169 },
      { name: 'code-review-regressions', usd: 6 },
      { name: 'code-review-quality', usd: 6 },
      { name: 'code-review-security', usd: 4 },
      { name: 'code-review-performance', usd: 4 },
    ],
    model: [
      { name: 'opus', usd: 5200 },
      { name: 'sonnet', usd: 2742 },
    ],
    effort: [
      { name: 'high', usd: 4800 },
      { name: 'medium', usd: 2100 },
      { name: 'runtime default', usd: 1042 },
    ],
    agent: [{ name: 'claude', usd: 7942 }],
  },
  back: {
    who: [
      {
        name: 'Checks',
        kind: 'check',
        retired: false,
        count: 484,
        top: { name: 'dashboard browser tests', count: 217 },
      },
      { name: 'code', kind: 'reviewer', retired: false, count: 357, top: null },
      { name: 'requirements', kind: 'reviewer', retired: false, count: 321, top: null },
      { name: 'behavior', kind: 'reviewer', retired: false, count: 245, top: null },
      {
        name: 'CI',
        kind: 'check',
        retired: false,
        count: 243,
        top: { name: 'server tests in random order', count: 102 },
      },
    ],
    checks: [
      { name: 'dashboard browser tests', count: 217 },
      { name: 'lint of changed files', count: 88 },
      { name: 'server types', count: 52 },
      { name: 'structure', count: 40 },
      { name: 'smoke', count: 31 },
      { name: 'knip', count: 22 },
      { name: 'worktree', count: 14 },
      { name: 'golden traces', count: 11 },
      { name: 'dashboard tree checks', count: 9 },
    ],
    ci: [
      { name: 'server tests in random order', count: 102 },
      { name: 'dashboard tests', count: 61 },
      { name: 'server tests', count: 37 },
      { name: 'architecture check', count: 24 },
      { name: 'browser test', count: 19 },
      { name: 'cycles', count: 11 },
      { name: 'dashboard build', count: 9 },
      { name: 'container smoke', count: 6 },
      { name: 'docs check', count: 4 },
    ],
    ciPassedChecks: 40,
  },
  cameBack: [133, 105, 35, 22, 67],
  busiest: { key: '2026-12-24', usd: 857 },
  dearest: {
    kind: 'epic',
    key: 'run-a',
    title: 'A request, a status change and a background pass each send a few exact queries',
    usd: 537,
    tasks: 19,
    ms: 29 * HOUR_MS,
    returns: 56,
  },
  rows: PERIOD_30_DAYS_ROWS,
};

/** The 1-day picture: today by hour, with yesterday as the period before. An epic is not done, so there is no epic cost. */
export const STATS_PAGE_1_DAY: StatsPage = {
  range: '1d',
  from: '2026-12-27',
  to: '2026-12-27',
  unit: 'hour',
  compared: true,
  figures: {
    spent: { value: 86, previous: 806 },
    tasks: { value: 9, previous: 61 },
    epics: { value: 0, previous: 7 },
    'task-cost': { value: 3.77, previous: 7.47 },
    'task-time': { value: 23 * MINUTE_MS, previous: 56 * MINUTE_MS },
    'first-try': { value: 0.78, previous: 0.18 },
    stalls: { value: 0, previous: 0 },
  },
  buckets: ONE_DAY_BUCKETS,
  tasks: {
    finished: 9,
    active: 0,
    failed: 0,
    averageUsd: 3.73,
    medianUsd: 3.77,
    medianMs: 23 * MINUTE_MS,
    back: 2,
    medianReturns: 0,
    firstTry: 0.78,
  },
  epics: {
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
  runs: {
    total: 9,
    done: 9,
    active: 0,
    failed: 0,
    merged: 10,
    doneUsd: 9.56,
    medianMs: 23 * MINUTE_MS,
    agentMs: 4 * HOUR_MS,
    limits: 0,
  },
  money: {
    work: { reviewers: 33.49, code: 21.66, planning: 17.5, backlogPlanner: 13.39 },
    step: [
      { name: 'implement', usd: 38.1 },
      { name: 'plan', usd: 17.5 },
      { name: 'code-review-code', usd: 15.2 },
      { name: 'Backlog planner', usd: 13.39 },
      { name: 'code-review-behavior', usd: 1.81 },
    ],
    model: [
      { name: 'opus', usd: 70 },
      { name: 'sonnet', usd: 16 },
    ],
    effort: [{ name: 'high', usd: 86 }],
    agent: [{ name: 'claude', usd: 86 }],
  },
  back: {
    who: [
      { name: 'Checks', kind: 'check', retired: false, count: 7, top: { name: 'lint of changed files', count: 3 } },
    ],
    checks: [
      { name: 'lint of changed files', count: 3 },
      { name: 'structure', count: 1 },
      { name: 'smoke', count: 1 },
      { name: 'dashboard browser tests', count: 1 },
      { name: 'server types', count: 1 },
    ],
    ci: [],
    ciPassedChecks: 0,
  },
  cameBack: [7, 1, 1, 0, 0],
  busiest: { key: '00', usd: 27 },
  dearest: {
    kind: 'run',
    key: 'run-1d-a',
    title: 'Checks wait less for a place, and the cycles job stops failing by chance',
    usd: 8.62,
    tasks: 0,
    ms: 35 * MINUTE_MS,
    returns: 0,
  },
  rows: { total: 9, rows: ONE_DAY_ROWS },
};

/** One page of All runs as the server answers it: the first rows of the 30-day picture. */
export const STATS_ROWS: StatsRows = PERIOD_30_DAYS_ROWS;

/** The query that asked for the first page of All runs, by cost, most first. */
export const STATS_ROWS_QUERY: StatsRowsQuery = {
  range: '30d',
  tz: 0,
  sort: 'cost',
  order: 'desc',
  all: false,
};

/** The range the page opens with when the address has none. */
export const STATS_RANGE_WORD: StatsRangeWord = '30d';

/** The figure the large chart shows when the address has none. */
export const STATS_FIGURE: StatsFigure = 'spent';
