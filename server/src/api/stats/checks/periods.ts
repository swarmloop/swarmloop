import type {
  CheckFigures,
  CheckLine,
  CheckWarn,
  ChecksCiMedians,
  ChecksView,
  CiJobLine,
  PeriodTime,
} from '../../../contract/views/stats';
import { median } from '../../../eta/median';
import type { PeriodCheck, PeriodJob, PeriodRun } from '../../../history/checks-figures/period-reads';
import { checkName, checkRanMs, checkWaitMs, groupBy } from '../../../pipeline/backlog/checks-report/report-figures';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const WEEK_MS = 7 * DAY_MS;

/** A 24-hour figure is marked when it is at least this many times the 7-day figure. */
const WARN_RATIO = 1.5;
/** How much more than the 7-day figure a 24-hour one must be to mark: running 30 s, waiting 60 s, failures 10 points. */
const WARN_RUNNING_MS = 30_000;
const WARN_WAITING_MS = 60_000;
const WARN_FAILURE_POINTS = 10;
/** A CI job whose medians are under this in both periods is counted, not listed. */
const LISTED_JOB_MS = 60_000;

type Period = 'day' | 'week';

/** The ids of the runs that finished in the last 24 hours and in the last 7 days, counted back from `now`. */
function idsByPeriod(runs: readonly PeriodRun[], now: number): Record<Period, Set<number>> {
  const finishedAfter = (span: number) =>
    new Set(runs.filter((run) => Date.parse(run.doneAt) >= now - span).map((run) => run.id));
  return { day: finishedAfter(DAY_MS), week: finishedAfter(WEEK_MS) };
}

/** The median checks and CI time of the runs, in ms; null without a run. */
export function mediansOf(runs: readonly Pick<PeriodRun, 'checksMs' | 'ciMs'>[]): ChecksCiMedians {
  return { checksMs: median(runs.map((run) => run.checksMs)), ciMs: median(runs.map((run) => run.ciMs)) };
}

function periodTime(runs: readonly PeriodRun[]): PeriodTime {
  return { runs: runs.length, ...mediansOf(runs) };
}

/** The median checks and CI time of the runs that finished in each period, with how many they are. */
export function timeOf(runs: readonly PeriodRun[], now: number): ChecksView['time'] {
  const ids = idsByPeriod(runs, now);
  return {
    day: periodTime(runs.filter((run) => ids.day.has(run.id))),
    week: periodTime(runs.filter((run) => ids.week.has(run.id))),
  };
}

function checkFigures(rows: PeriodCheck[]): CheckFigures {
  const failed = rows.filter((row) => row.status === 'failed').length;
  const running = rows.map(checkRanMs).filter((ms): ms is number => ms !== null);
  const waiting = rows.map(checkWaitMs).filter((ms): ms is number => ms !== null);
  return {
    runs: new Set(rows.map((row) => row.runId)).size,
    runningMs: median(running),
    // A wait the clock made negative counts as none, as the checks report counts it.
    waitingMs: median(waiting.map((ms) => Math.max(0, ms))),
    failedPct: rows.length > 0 ? (failed * 100) / rows.length : null,
  };
}

function warns(day: number | null, week: number | null, least: number): boolean {
  return day !== null && week !== null && day >= week * WARN_RATIO && day - week >= least;
}

function warnOf(day: CheckFigures, week: CheckFigures): CheckWarn {
  return {
    running: warns(day.runningMs, week.runningMs, WARN_RUNNING_MS),
    waiting: warns(day.waitingMs, week.waitingMs, WARN_WAITING_MS),
    failures: warns(day.failedPct, week.failedPct, WARN_FAILURE_POINTS),
  };
}

/** Longest first by the 24-hour figure, by the 7-day one for what did not run in the 24 hours; no figure last. */
function byLongest<T>(figureOf: (item: T) => number | null): (a: T, b: T) => number {
  return (a, b) => (figureOf(b) ?? -1) - (figureOf(a) ?? -1);
}

/** Each check, grouped by name, with its figures for both periods, the longest first. */
export function checksOf(runs: readonly PeriodRun[], checks: PeriodCheck[], now: number): CheckLine[] {
  const ids = idsByPeriod(runs, now);
  const measured = checks.filter((row) => row.status === 'passed' || row.status === 'failed');
  const byName = groupBy(measured, checkName);
  return [...byName]
    .map(([name, rows]) => {
      const day = checkFigures(rows.filter((row) => ids.day.has(row.runId)));
      const week = checkFigures(rows.filter((row) => ids.week.has(row.runId)));
      return { name, day, week, warn: warnOf(day, week) };
    })
    .sort(byLongest(({ day, week }) => day.runningMs ?? week.runningMs));
}

/** The median time of a job's runs in a period, in ms. */
function jobMedian(jobs: PeriodJob[], ids: ReadonlySet<number>): number | null {
  return median(jobs.filter((job) => ids.has(job.runId)).map((job) => job.durationMs));
}

/** Each CI job's median time in both periods, the longest first; the jobs under a minute in both are only counted. */
export function ciJobsOf(runs: readonly PeriodRun[], jobs: PeriodJob[], now: number): ChecksView['ciJobs'] {
  const ids = idsByPeriod(runs, now);
  const lines: CiJobLine[] = [...groupBy(jobs, (job) => job.name)].map(([name, group]) => ({
    name,
    dayMs: jobMedian(group, ids.day),
    weekMs: jobMedian(group, ids.week),
  }));
  const listed = lines.filter(({ dayMs, weekMs }) => (dayMs ?? 0) >= LISTED_JOB_MS || (weekMs ?? 0) >= LISTED_JOB_MS);
  return {
    listed: listed.sort(byLongest(({ dayMs, weekMs }) => dayMs ?? weekMs)),
    underMinute: lines.length - listed.length,
  };
}
