import type { ServerStallKind } from '../states/server-stall';

/** How a run ended up, for the statistics: done, still going (running, waiting, stopped), or failed (failed, blocked). */
export type RunOutcome = 'done' | 'active' | 'failed';

/** One local day of the statistics range. Runs count by the day they started; spend and returns by the day they happened. */
export interface StatsDay {
  day: string;
  done: number;
  active: number;
  failed: number;
  /** Epics and tasks that started on the day, by outcome. */
  epics: Record<RunOutcome, number>;
  tasks: Record<RunOutcome, number>;
  usd: number;
  returns: number;
  /** Done runs of the day that were merged, and that were closed without a merge. Both are also in `done`. */
  merged: number;
  closed: number;
  /** Median time from done to merge of the day's merged runs; null without one. */
  medianToMergeMs: number | null;
  /** Server stalls of the day by kind, and the time they took, counted by the local day the stall started. */
  stalls: Record<ServerStallKind, number>;
  stalledMs: number;
}

/**
 * The figures of one unit of work. An epic is a run with subtasks (cost: its own spend and its subtasks'; time: its start
 * to its done). A task is a run without subtasks, alone or a subtask (its own cost and working time). `finished`,
 * `active` and `failed` count by outcome. The medians, `back` (units that came back at least once) and `medianReturns`
 * are over the finished ones; a median is null, or 0 for cost, without one.
 */
export interface StatsUnit {
  finished: number;
  active: number;
  failed: number;
  medianUsd: number;
  medianMs: number | null;
  back: number;
  medianReturns: number | null;
}

/** Spend and tokens of one step, model, effort or agent. `count` is visits for steps, models and efforts, runs for agents. */
export interface StatsShare {
  name: string;
  usd: number;
  tokens: number;
  count: number;
}

export interface StatsRun {
  key: string;
  name: string;
  /** A short title for a person: at most 70 characters, no markdown. */
  title: string;
  status: string;
  outcome: RunOutcome;
  /** An epic when the run has subtasks (its figures include theirs), else a task. */
  kind: 'epic' | 'task';
  usd: number;
  returns: number;
  /** Bash tool calls of the run that changed files through a script or `sed -i`. */
  shellEdits: number;
  durationMs: number;
  createdAt: string;
}

/** One source of returns. A `checks` reason lists the commands that failed most. */
export interface StatsReason {
  name: string;
  returns: number;
  commands?: { name: string; returns: number }[];
}

/** `only`: CI failed where the checks had passed, with the jobs that did it. `withChecks`: the rest. */
export interface StatsCiReturns {
  only: number;
  withChecks: number;
  jobs: { name: string; returns: number }[];
}

export interface StatsTotals {
  runs: number;
  done: number;
  active: number;
  failed: number;
  usd: number;
  tokensIn: number;
  tokensOut: number;
  /** Times a reviewer sent the work back to implementation. */
  reviewReturns: number;
  /** Every return by the loop counter that sent it back (`checks`, `review`, `pipeline`, ...), most first. */
  returnsByKind: { kind: string; returns: number }[];
  /** Times the CI pipeline sent the work back. */
  pipelineReturns: number;
  /** Done runs that never went back. */
  firstPass: number;
  /** Launches that ended on a provider usage limit. A limited launch is no attempt of its step. */
  limits: number;
  /** Time the agents worked, summed over steps. */
  agentMs: number;
  /** Median working time of a done run; null without one. */
  medianDoneMs: number | null;
  /** Done runs whose merge requests were merged, and whose were closed without a merge. Both are also in `done`. */
  merged: number;
  closed: number;
  /** Median time from done to merge of the merged runs; null without one. */
  medianToMergeMs: number | null;
  /** Requirement ids the requirements reviewer's last round marked met, over the merged counted runs of the range. */
  requirementsMet: number;
  /** All requirement ids of those runs. A run without per-id statuses adds nothing to either count. */
  requirementsTotal: number;
  /** Returns (reviewers, checks, CI) in the merged counted runs of the range, subtasks included. */
  caughtAndFixed: number;
  /** Prompts of runs a person started, answers with a person, and person plan-chat and backlog-chat messages written in the range, each counted once. */
  personMessages: number;
  /** The server stalls that began on the days of the range: the sum of the days' stalls, as the server counts it. */
  stalls: {
    count: number;
    stalledMs: number;
    byKind: Record<ServerStallKind, number>;
  };
}

/** The range of the Stats page. Default `30d`. */
export type StatsRangeWord = '1d' | '7d' | '30d' | 'all';

/** The figure the large chart shows. Default `spent`. */
export type StatsFigure = 'spent' | 'tasks' | 'epics' | 'task-cost' | 'task-time' | 'first-try' | 'stalls';

/** The range's spend in dollars, split in four groups that add up to it. */
export interface WorkMoney {
  /** The reviewers and their report. */
  reviewers: number;
  /** Writing code and fixing returns. */
  code: number;
  /** Planning and research. */
  planning: number;
  /** The backlog planner's turns. */
  backlogPlanner: number;
}

/** One source of returns: checks, CI or a reviewer. One return can name several sources. */
export interface ReturnSource {
  name: string;
  kind: 'check' | 'reviewer';
  count: number;
  /** True for a reviewer that no longer exists; its returns in the range show under its own name. */
  retired: boolean;
}

/** The Stats page: one period, its seven figures with the period before, its chart and its breakdowns. */
export interface StatsPage {
  range: StatsRangeWord;
  /** The first and last local day of the period, `YYYY-MM-DD`. */
  from: string;
  to: string;
  /** Hours for `1d`, days for the other ranges. */
  unit: 'hour' | 'day';
  /** False for `all` and when the period before starts before the first run. */
  compared: boolean;
  figures: Record<StatsFigure, { value: number | null; previous: number | null }>;
  buckets: {
    /** `YYYY-MM-DD` for days, `HH` for hours. */
    keys: string[];
    spent: number[];
    tasks: number[];
    epics: number[];
    taskCost: (number | null)[];
    taskTime: (number | null)[];
    /** Share of the bucket's done tasks that nothing sent back, 0 to 1. */
    firstTry: (number | null)[];
    stalls: number[];
  };
  tasks: {
    finished: number;
    active: number;
    failed: number;
    averageUsd: number | null;
    medianUsd: number | null;
    medianMs: number | null;
    /** Finished tasks that came back at least once. */
    back: number;
    medianReturns: number | null;
    /** Share of the finished tasks that nothing sent back, 0 to 1. */
    firstTry: number | null;
  };
  epics: {
    finished: number;
    active: number;
    failed: number;
    averageUsd: number | null;
    medianUsd: number | null;
    medianMs: number | null;
    /** Finished epics that came back at least once. */
    back: number;
    medianReturns: number | null;
    /** Share of the finished epics that nothing sent back, 0 to 1. */
    firstTry: number | null;
  };
  runs: {
    total: number;
    done: number;
    active: number;
    failed: number;
    merged: number;
    /** All spend of the period divided by the done runs; null without one. */
    doneUsd: number | null;
    medianMs: number | null;
    agentMs: number;
    /** Launches that ended on a provider usage limit. */
    limits: number;
  };
  money: {
    work: WorkMoney;
    step: { name: string; usd: number }[];
    model: { name: string; usd: number }[];
    effort: { name: string; usd: number }[];
    agent: { name: string; usd: number }[];
  };
  back: {
    /** Who sent work back: each reviewer, Checks and CI with its count. `top` is the check's command that failed most, for Checks and CI; null for a reviewer. */
    who: { name: string; retired: boolean; count: number; top: { name: string; count: number } | null }[];
    checks: { name: string; count: number }[];
    ci: { name: string; count: number }[];
    /** CI returns that came after every check of the same content had passed. */
    ciPassedChecks: number;
  };
  /** How many runs went back 0, 1, 2, 3 and 4 or more times. */
  cameBack: number[];
  busiest: { key: string; usd: number } | null;
  /** The dearest done epic of the period, else the dearest done run. `tasks` is its number of parts. */
  dearest: {
    kind: 'epic' | 'run';
    key: string;
    title: string;
    usd: number;
    tasks: number;
    ms: number;
    returns: number;
  } | null;
  rows: StatsRows;
}

/** A page of All runs: the count of all its runs and the rows of this page, in the query's sort and order. */
export interface StatsRows {
  total: number;
  rows: {
    key: string;
    title: string;
    kind: 'run' | 'epic' | 'task';
    /** The state of the run, as StatsRun.status has it. */
    status: string;
    usd: number;
    returns: number;
    shellEdits: number;
    ms: number;
    createdAt: string;
  }[];
}

/** The query of a page of All runs. `bucket` picks the day or hour a click chose; `unit` picks the tasks or the epics of it. Default sort `cost`. */
export interface StatsRowsQuery {
  range: StatsRangeWord;
  /** The viewer's time zone offset in minutes, as the other views take it. */
  tz: number;
  sort: 'cost' | 'sent-back' | 'edits-through-the-shell' | 'time' | 'started';
  order: 'asc' | 'desc';
  all: boolean;
  bucket?: string;
  unit?: 'tasks' | 'epics';
}

/** An hour `HH` from 00 to 23: the bucket of the `1d` range. */
export function isStatsHour(key: string): boolean {
  return /^\d{2}$/.test(key) && Number(key) < 24;
}

/** A local day `YYYY-MM-DD` that exists in the calendar: the bucket of the other ranges. */
export function isStatsDay(key: string): boolean {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!day) return false;
  const [year, month, date] = day.slice(1).map(Number);
  const utc = new Date(Date.UTC(year, month - 1, date));
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === date;
}

/** The bucket a click picks for a range: an hour for `1d`, else a day. */
export function isStatsBucket(key: string, range: StatsRangeWord): boolean {
  return range === '1d' ? isStatsHour(key) : isStatsDay(key);
}

/** The runs started from `from` to `to` (local days, inclusive) and everything they did. */
export interface StatsView {
  from: string;
  to: string;
  totals: StatsTotals;
  epics: StatsUnit;
  tasks: StatsUnit;
  days: StatsDay[];
  steps: StatsShare[];
  models: StatsShare[];
  /** Spend by the effort the visit ran with; a visit that named none is under `runtime default`. */
  efforts: StatsShare[];
  agents: StatsShare[];
  /** Who sent work back: one reviewer per entry, and `pipeline` for CI. */
  reasons: StatsReason[];
  /** Pipeline returns split by whether the checks of the same content had passed. */
  ciReturns: StatsCiReturns;
  /** How many runs went back 0, 1, 2, 3 and 4 or more times. */
  returnsPerRun: { returns: string; runs: number }[];
  /** Every run of the range without a parent, newest first. */
  runs: StatsRun[];
  /** The subtasks that count as tasks (not the skipped ones), newest first, with their own figures. */
  subtasks: StatsRun[];
}

/** The median minutes, in ms, a finished run spent in checks and in CI; null without a run. */
export interface PeriodTime {
  runs: number;
  checksMs: number | null;
  ciMs: number | null;
}

/** The medians of the checks and CI time of a day's, or a tuning's window's, finished runs. */
export interface ChecksCiMedians {
  checksMs: number | null;
  ciMs: number | null;
}

/** One local day of the chart: `day` is `YYYY-MM-DD` in the viewer's time zone. */
export interface ChecksDay extends ChecksCiMedians {
  day: string;
}

/** A merged task that tunes checks, with the medians of the runs that finished in the 24 hours before and after it. */
export interface ChecksTuning {
  key: string;
  title: string;
  mergedAt: string;
  before: ChecksCiMedians;
  after: ChecksCiMedians;
  runsAfter: number;
}

/** What one check measured over a period: its runs, median running time and wait before it starts, and the share that failed. */
export interface CheckFigures {
  runs: number;
  runningMs: number | null;
  waitingMs: number | null;
  failedPct: number | null;
}

/** Which of a check's 24-hour figures is at least 1.5 times its 7-day figure by enough to mark. */
export interface CheckWarn {
  running: boolean;
  waiting: boolean;
  failures: boolean;
}

export interface CheckLine {
  name: string;
  day: CheckFigures;
  week: CheckFigures;
  warn: CheckWarn;
}

/** One CI job's median time in each period. */
export interface CiJobLine {
  name: string;
  dayMs: number | null;
  weekMs: number | null;
}

/** The Checks and CI page of Stats for one backlog: the last 24 hours and the last 7 days, counted back from the read. */
export interface ChecksView {
  time: { day: PeriodTime; week: PeriodTime };
  /** Always 7 days, oldest first, the last being today. */
  days: ChecksDay[];
  /** The newest 10 merged tuning runs, newest first. */
  tunings: ChecksTuning[];
  /** The merged tunings not in `tunings`. */
  olderTunings: number;
  checks: CheckLine[];
  /** The jobs of 1 minute or more, longest first; the jobs under a minute are only counted. */
  ciJobs: { listed: CiJobLine[]; underMinute: number };
}
