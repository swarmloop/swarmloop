import type { StatsDay, StatsRun, StatsView } from '../../contract/api';
import type { QuarterRow } from '../../history/kept-figures/figure-reads';
import type { StatsRunRow } from '../../history/stats/range-runs';
import type { StatsStallRow } from '../../history/stats/stats.repository';
import { round } from './groups';
import { readOutcome } from '../../history/run-state';
import { runName } from '../run-view/flow/flow';
import { viewTitle } from '../run-view/run-title';
import { localDay, MINUTE_MS } from '../done-lately/local-day';
import { keptBucketsOf, shiftDay, totalOf } from './counting';
import { stallsOf } from './stalls';
import { spendOf } from './spend';
import { returnsOf } from './returns';
import { countedRunsOf, endedBy, median, outcomeOf, subtaskTasksOf, sumOver, unitsOf } from './units';

export { localDay, outcomeOf };

const RETURN_BUCKETS = ['0', '1', '2', '3', '4+'];

/** The widest time-zone offset a viewer's clock can have, in minutes. */
export const MAX_TZ_OFFSET = 14 * 60;

/** The last `days` local days, or every day when `days` is 0. Either way the days start no earlier than the first run. */
export interface StatsRange {
  days: number;
  /** Minutes the viewer's clock is behind UTC, as `Date.getTimezoneOffset` gives them (Warsaw in winter: -60). */
  tzOffset: number;
}

/** The UTC time the first day of the range starts at, or null for every run. */
export function rangeStart(now: number, range: StatsRange): string | null {
  if (range.days <= 0) {
    return null;
  }
  const first = shiftDay(localDay(now, range.tzOffset), 1 - range.days);
  return new Date(Date.parse(`${first}T00:00:00Z`) + range.tzOffset * MINUTE_MS).toISOString();
}

function emptyDays(from: string, to: string): Map<string, StatsDay> {
  const days = new Map<string, StatsDay>();
  for (let day = from; day <= to; day = shiftDay(day, 1)) {
    days.set(day, {
      day,
      done: 0,
      active: 0,
      failed: 0,
      epics: { done: 0, active: 0, failed: 0 },
      tasks: { done: 0, active: 0, failed: 0 },
      usd: 0,
      returns: 0,
      merged: 0,
      closed: 0,
      medianToMergeMs: null,
      stalls: { 'server-blocked': 0, 'host-paused': 0 },
      stalledMs: 0,
    });
  }
  return days;
}

/** Time from a run's done to the last of its merges. Null for a run that was not merged, or whose done time is unknown. */
function toMergeMs(run: StatsRunRow): number | null {
  const outcome = readOutcome(run.mergeOutcome);
  const doneAt = Date.parse(run.doneAt ?? '');
  if (!outcome || !('merged' in outcome) || !Number.isFinite(doneAt)) {
    return null;
  }
  const at = Math.max(...Object.values(outcome.merged).map((fact) => Date.parse(fact.at)));
  return Number.isFinite(at) ? Math.max(0, at - doneAt) : null;
}

function newestFirst(a: StatsRun, b: StatsRun): number {
  return b.createdAt.localeCompare(a.createdAt) || a.key.localeCompare(b.key);
}

/** What the statistics are built from: the kept quarter rows of the range, the runs' own rows and the server stalls. */
export interface StatsInputs {
  /** When the first run was created and the first backlog planner turn ended; null before any. */
  first: { firstRunAt: string | null; plannerAt: string | null };
  quarters: QuarterRow[];
  runs: StatsRunRow[];
  stalls: StatsStallRow[];
}

/**
 * The local days of the range: the last `range.days`, or all, and in either case no earlier than the first run or the
 * first backlog planner turn, whichever came first. Planning often comes before the first run, so no spend is left out.
 */
export function rangeDays(now: number, range: StatsRange, first: StatsInputs['first']): { from: string; to: string } {
  const to = localDay(now, range.tzOffset);
  const instants = [first.firstRunAt, first.plannerAt].filter((at): at is string => at !== null);
  const firstDay = [to, ...instants.map((at) => localDay(at, range.tzOffset))].sort()[0];
  return { from: range.days > 0 ? [shiftDay(to, 1 - range.days), firstDay].sort()[1] : firstDay, to };
}

const sumOf = (quarters: QuarterRow[], figure: 'requirementsMet' | 'requirementsTotal' | 'personMessages'): number =>
  quarters.reduce((sum, row) => sum + row[figure], 0);

/** The statistics of the kept figures in `inputs`. `requirements` is the latest requirements document of the runs it titles, by run id. */
export function buildStats(
  inputs: StatsInputs,
  now: number,
  range: StatsRange,
  requirements: Map<number, string> = new Map(),
): StatsView {
  const { quarters, runs: rows } = inputs;
  const { from, to } = rangeDays(now, range, inputs.first);
  const days = emptyDays(from, to);
  const spend = spendOf(quarters, rows);
  const returns = returnsOf(quarters);
  const daily = keptBucketsOf(quarters, { from, to, unit: 'day' });
  for (const { key, usd, returns: back, merged } of daily) {
    Object.assign(days.get(key) as StatsDay, { usd, returns: back, merged });
  }
  const inRange = totalOf(daily);
  const stalls = stallsOf(inputs.stalls, days, range.tzOffset);

  const byId = new Map(rows.map((run) => [run.id, run]));
  const own = (of: (run: StatsRunRow) => number) => (id: number) =>
    byId.has(id) ? of(byId.get(id) as StatsRunRow) : 0;
  const usdOf = own((run) => run.spentUsd);
  const returnsOfRun = own((run) => run.returns);
  const workMsOf = own((run) => run.activeMs);
  const buckets = RETURN_BUCKETS.map(() => 0);
  const counts = { done: 0, active: 0, failed: 0 };
  const doneDurations: number[] = [];
  const toMerge: number[] = [];
  const toMergeByDay = new Map<string, number[]>();
  let closed = 0;
  let caughtAndFixed = 0;
  let firstPass = 0;
  const countedRuns = countedRunsOf(rows);
  /** A run as the table shows it: its own figures, and its subtasks' when it has any. */
  const rowOf = (run: StatsRunRow, ids: number[]): StatsRun => ({
    key: run.key,
    name: runName(run.key, run.prompt),
    title: viewTitle({ key: run.key, title: run.title, briefHead: run.prompt }, requirements.get(run.id) ?? null),
    status: run.status,
    outcome: outcomeOf(run.status),
    kind: ids.length > 1 ? 'epic' : 'task',
    usd: round(sumOver(ids, usdOf)),
    returns: sumOver(ids, returnsOfRun),
    shellEdits: sumOver(
      ids,
      own((found) => found.shellEdits),
    ),
    durationMs: sumOver(ids, workMsOf),
    createdAt: run.createdAt,
  });
  const runs: StatsRun[] = countedRuns.map(({ run, ids }) => {
    const row = rowOf(run, ids);
    const { outcome, returns: backs, durationMs } = row;
    counts[outcome] += 1;
    const ending = endedBy(run);
    if (ending === 'merged') {
      caughtAndFixed += backs;
    }
    buckets[Math.min(backs, RETURN_BUCKETS.length - 1)] += 1;
    if (outcome === 'done' && backs === 0) {
      firstPass += 1;
    }
    if (outcome === 'done' && durationMs > 0) {
      doneDurations.push(durationMs);
    }
    const day = days.get(localDay(run.createdAt, range.tzOffset));
    if (day) {
      day[outcome] += 1;
    }
    if (outcome === 'done' && (ending === 'merged' || ending === 'closed')) {
      if (ending === 'closed') {
        closed += 1;
        if (day) {
          day.closed += 1;
        }
      }
      const ms = toMergeMs(run);
      if (ms !== null) {
        toMerge.push(ms);
        if (day) {
          toMergeByDay.set(day.day, [...(toMergeByDay.get(day.day) ?? []), ms]);
        }
      }
    }
    return row;
  });

  const units = unitsOf(rows, { usdOf, returnsOf: returnsOfRun, workMsOf, days, tzOffset: range.tzOffset });
  return {
    from,
    to,
    epics: units.epics,
    tasks: units.tasks,
    totals: {
      runs: countedRuns.length,
      ...counts,
      usd: round(inRange.usd),
      tokensIn: spend.totals.tokensIn,
      tokensOut: spend.totals.tokensOut,
      reviewReturns: returns.review,
      pipelineReturns: returns.pipeline,
      returnsByKind: returns.kinds,
      firstPass,
      limits: spend.limits,
      agentMs: spend.totals.agentMs,
      medianDoneMs: median(doneDurations),
      merged: inRange.merged,
      closed,
      medianToMergeMs: median(toMerge),
      requirementsMet: sumOf(quarters, 'requirementsMet'),
      requirementsTotal: sumOf(quarters, 'requirementsTotal'),
      caughtAndFixed,
      personMessages: sumOf(quarters, 'personMessages'),
      stalls,
    },
    days: [...days.values()].map((day) => ({
      ...day,
      usd: round(day.usd),
      medianToMergeMs: median(toMergeByDay.get(day.day) ?? []),
    })),
    steps: spend.steps,
    models: spend.models,
    efforts: spend.efforts,
    agents: spend.agents,
    reasons: returns.reasons,
    ciReturns: returns.ci,
    returnsPerRun: RETURN_BUCKETS.map((bucket, index) => ({ returns: bucket, runs: buckets[index] })),
    runs: runs.sort(newestFirst),
    subtasks: subtaskTasksOf(rows)
      .map((run) => rowOf(run, [run.id]))
      .sort(newestFirst),
  };
}
