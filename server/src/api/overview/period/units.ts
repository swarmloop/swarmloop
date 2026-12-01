import type { OverviewUnits } from '../../../contract/api';
import type { StatsRunRow } from '../../../history/stats/stats.repository';
import { round } from '../../stats/groups';
import { countedRunsOf, endedBy, epicMs, median, medianMs, sumOver, taskMs } from '../../stats/units';

/** What a unit's figures are read from, by run id: its spend and the time its agents worked. No planner turn is in a spend. */
interface UnitReads {
  usdOf: (id: number) => number;
  workMsOf: (id: number) => number;
}

/** A run and the ids whose spend is its own, itself first. */
interface Unit {
  run: StatsRunRow;
  ids: number[];
}

/**
 * The tasks merged: a run without subtasks, or a subtask of a counted run, that ended merged. A subtask its epic
 * skipped is not one. `runs` are the top-level runs merged in the range and their subtasks; a planned run is in no count.
 */
function tasksOf(runs: StatsRunRow[]): Unit[] {
  const byId = new Map(runs.map((run) => [run.id, run]));
  return countedRunsOf(runs)
    .flatMap(({ run, ids }) => (ids.length === 1 ? [run] : ids.slice(1).flatMap((id) => byId.get(id) ?? [])))
    .filter((run) => endedBy(run) === 'merged')
    .map((run) => ({ run, ids: [run.id] }));
}

/** The runs merged that have subtasks; their ids carry the subtasks', so an epic's cost is the sum. */
function epicsOf(runs: StatsRunRow[]): Unit[] {
  return countedRunsOf(runs).filter(({ run, ids }) => ids.length > 1 && endedBy(run) === 'merged');
}

/** The ids of the tasks merged in the range, for the facts that read their returns. */
export function mergedTaskIds(runs: StatsRunRow[]): number[] {
  return tasksOf(runs).map(({ run }) => run.id);
}

function dollars(values: number[]): number {
  return (median(values.map((usd) => Math.round(usd * 100))) ?? 0) / 100;
}

function average(values: number[]): number {
  return values.length === 0 ? 0 : round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

/** What each task merged and each epic merged in the range cost and took, before any count, average or median. */
export interface UnitValues {
  tasks: { usd: number; workMs: number }[];
  epics: { usd: number; tasksInside: number; epicMs: number }[];
}

/**
 * The values of the tasks and the epics merged in the range. An epic's cost is its own and all its tasks'; its time
 * runs from its start to done, a task's is the time its agents worked. No cost holds a backlog planner turn.
 */
export function unitValuesOf(runs: StatsRunRow[], reads: UnitReads): UnitValues {
  const byId = new Map(runs.map((run) => [run.id, run]));
  return {
    tasks: tasksOf(runs).map(({ ids }) => ({ usd: sumOver(ids, reads.usdOf), workMs: taskMs(ids[0], reads.workMsOf) })),
    epics: epicsOf(runs).map((unit) => ({
      usd: sumOver(unit.ids, reads.usdOf),
      tasksInside: unit.ids.slice(1).filter((id) => endedBy(byId.get(id) ?? { state: null }) !== 'skipped').length,
      epicMs: epicMs(unit.run) ?? 0,
    })),
  };
}

/** The counts, averages and medians of the unit values. */
export function unitsOfValues({ tasks, epics }: UnitValues): OverviewUnits {
  const taskUsd = tasks.map(({ usd }) => usd);
  const epicUsd = epics.map(({ usd }) => usd);
  return {
    tasks: {
      count: tasks.length,
      averageUsd: average(taskUsd),
      medianUsd: dollars(taskUsd),
      medianMs: medianMs(tasks.map(({ workMs }) => workMs)) ?? 0,
    },
    epics: {
      count: epics.length,
      medianTasks: median(epics.map(({ tasksInside }) => tasksInside)) ?? 0,
      averageUsd: average(epicUsd),
      medianUsd: dollars(epicUsd),
      medianMs: medianMs(epics.map(({ epicMs: ms }) => ms)) ?? 0,
    },
  };
}
