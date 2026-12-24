import type { RunOutcome, StatsDay, StatsUnit } from '../../contract/api';
import { readOutcome } from '../../history/run-state';
import type { StatsRunRow } from '../../history/stats/stats.repository';
import { round } from './groups';
import { localDay } from '../done-lately/local-day';

/** One run for the statistics: the run and the ids whose spend and returns are its own, itself first. */
interface Unit {
  run: StatsRunRow;
  ids: number[];
}

/** What a unit's figures are read from: spend, returns and working time by run id, and the days to count on. */
interface UnitReads {
  usdOf: (id: number) => number;
  returnsOf: (id: number) => number;
  workMsOf: (id: number) => number;
  days: Map<string, StatsDay>;
  tzOffset: number;
}

/**
 * How a done run of the stats ended. A run stored done with no merge outcome was skipped: a run that waits on its merge
 * is stored waiting. Null for a run that is not done.
 */
export function endedBy(run: Pick<StatsRunRow, 'state' | 'mergeOutcome'>): 'merged' | 'closed' | 'skipped' | null {
  if (run.state !== 'done') return null;
  const merge = readOutcome(run.mergeOutcome);
  if (!merge) return 'skipped';
  return 'merged' in merge ? 'merged' : 'closed';
}

/** How a run ended up, from its status: done, failed or still active. */
export function outcomeOf(status: string): RunOutcome {
  if (status === 'done') {
    return 'done';
  }
  return status === 'failed' ? 'failed' : 'active';
}

/**
 * The rows the statistics count: the runs without a parent, in the order they came in. Each one carries its own id and
 * the ids of its subtasks, whatever their state. A subtask whose parent is not in the rows is not counted. A planned run
 * (a backlog task that has not started) is in no count.
 */
export function countedRunsOf<Run extends Pick<StatsRunRow, 'id' | 'parentRunId' | 'planned'>>(
  runs: Run[],
): { run: Run; ids: number[] }[] {
  const children = new Map<number, number[]>();
  for (const run of runs) {
    const parent = run.parentRunId ?? null;
    if (parent !== null) {
      children.set(parent, [...(children.get(parent) ?? []), run.id]);
    }
  }
  return runs
    .filter((run) => (run.parentRunId ?? null) === null)
    .filter((run) => !run.planned)
    .map((run) => ({ run, ids: [run.id, ...(children.get(run.id) ?? [])] }));
}

/** One per-id number added over the ids of a counted run. */
export function sumOver(ids: number[], of: (id: number) => number): number {
  return ids.reduce((sum, id) => sum + of(id), 0);
}

function exactMedian(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The mean of the values rounded to cents; 0 for none. */
export function average(values: number[]): number {
  return values.length === 0 ? 0 : round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

/** The median in whole numbers. */
export function median(values: number[]): number | null {
  const exact = exactMedian(values);
  return exact === null ? null : Math.round(exact);
}

/** The runs that have subtasks. Their ids carry the subtasks', so an epic's cost and returns are the sum. */
function epicsOf(runs: StatsRunRow[]): Unit[] {
  return countedRunsOf(runs).filter(({ ids }) => ids.length > 1);
}

/**
 * The runs without subtasks: a run that worked alone and each subtask of a counted run. A run whose stored state is
 * `skipped` (f123) is in none: it ended without being done or failed. Its spend stays in its epic's ids.
 */
function tasksOf(runs: StatsRunRow[]): Unit[] {
  const byId = new Map(runs.map((run) => [run.id, run]));
  return countedRunsOf(runs)
    .flatMap(({ run, ids }) => (ids.length === 1 ? [run] : ids.slice(1).flatMap((id) => byId.get(id) ?? [])))
    .filter((run) => endedBy(run) !== 'skipped')
    .map((run) => ({ run, ids: [run.id] }));
}

/** The tasks that are subtasks, as rows: what a day of the tasks chart opens besides the runs that worked alone. */
export function subtaskTasksOf(runs: StatsRunRow[]): StatsRunRow[] {
  return tasksOf(runs)
    .map(({ run }) => run)
    .filter((run) => (run.parentRunId ?? null) !== null);
}

/** A task's time: the time its agents worked, its run's active time. The one definition of a task's time. */
export function taskMs<Id>(id: Id, workMsOf: (id: Id) => number): number {
  return workMsOf(id);
}

/**
 * An epic's time: from the start of its run to its done time. Null when the run has no done time or the span is not a
 * number of 0 or more. The one definition of an epic's time.
 */
export function epicMs(run: Pick<StatsRunRow, 'createdAt' | 'doneAt'>): number | null {
  const ms = Date.parse(run.doneAt ?? '') - Date.parse(run.createdAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

/** The median of the times of tasks or epics, in whole milliseconds: only times above 0 count. Null with none. */
export function medianMs(times: (number | null)[]): number | null {
  return median(times.filter((ms): ms is number => ms !== null && ms > 0));
}

/** The figures of one kind of unit, and the units counted by the day they started. Time and returns are of finished ones. */
function figuresOf(
  units: Unit[],
  reads: UnitReads,
  timeOf: (unit: Unit) => number | null,
  perDay: 'epics' | 'tasks',
): StatsUnit {
  const counts = { done: 0, active: 0, failed: 0 };
  for (const unit of units) {
    const outcome = outcomeOf(unit.run.status);
    counts[outcome] += 1;
    const day = reads.days.get(localDay(unit.run.createdAt, reads.tzOffset));
    if (day) {
      day[perDay][outcome] += 1;
    }
  }
  const finished = units.filter(({ run }) => outcomeOf(run.status) === 'done');
  const returns = finished.map(({ ids }) => sumOver(ids, reads.returnsOf));
  return {
    finished: counts.done,
    active: counts.active,
    failed: counts.failed,
    medianUsd: round(exactMedian(finished.map(({ ids }) => sumOver(ids, reads.usdOf))) ?? 0),
    medianMs: medianMs(finished.map(timeOf)),
    back: returns.filter((count) => count > 0).length,
    medianReturns: median(returns),
  };
}

/** Epics and tasks, each counted once, and the day counts of each. */
export function unitsOf(runs: StatsRunRow[], reads: UnitReads): { epics: StatsUnit; tasks: StatsUnit } {
  return {
    epics: figuresOf(epicsOf(runs), reads, ({ run }) => epicMs(run), 'epics'),
    tasks: figuresOf(tasksOf(runs), reads, ({ ids }) => taskMs(ids[0], reads.workMsOf), 'tasks'),
  };
}
