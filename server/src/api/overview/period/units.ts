import type { OverviewUnits } from '../../../contract/api';
import type { RunFiguresRow } from '../../../history/kept-figures/figure-reads';
import { average, countedRunsOf, endedBy, epicMs, median, medianMs, taskMs } from '../../stats/units';

/** The columns of a run's row that its unit values are read from. */
export type UnitRun = Pick<
  RunFiguresRow,
  | 'id'
  | 'parentRunId'
  | 'planned'
  | 'state'
  | 'mergeOutcome'
  | 'createdAt'
  | 'doneAt'
  | 'milestoneId'
  | 'spentUsd'
  | 'activeMs'
  | 'returns'
  | 'subtasksUsd'
>;

/**
 * The tasks merged: a run without subtasks, or a subtask of a counted run, that ended merged. A subtask its epic
 * skipped is not one. `runs` are the top-level runs merged in the range and their subtasks; a planned run is in no count.
 */
function tasksOf(runs: UnitRun[]): UnitRun[] {
  const byId = new Map(runs.map((run) => [run.id, run]));
  return countedRunsOf(runs)
    .flatMap(({ run, ids }) => (ids.length === 1 ? [run] : ids.slice(1).flatMap((id) => byId.get(id) ?? [])))
    .filter((run) => endedBy(run) === 'merged');
}

/** The top-level runs done in the range and their subtasks: the runs whose merges the period counts, whenever they were created. */
export function mergedRunsOf<Run extends Pick<UnitRun, 'id' | 'parentRunId' | 'planned' | 'doneAt'>>(
  runs: readonly Run[],
  since: string | null,
): Run[] {
  const done = new Set(
    runs
      .filter(
        (run) =>
          run.parentRunId === null && !run.planned && run.doneAt !== null && (since === null || run.doneAt >= since),
      )
      .map(({ id }) => id),
  );
  return runs.filter((run) => done.has(run.id) || (run.parentRunId !== null && done.has(run.parentRunId)));
}

/** What each task merged and each epic merged in the range cost and took, before any count, average or median. */
export interface UnitValues {
  tasks: { usd: number; workMs: number; returns: number; milestoneId: number | null; ofEpic: boolean }[];
  epics: { usd: number; tasksInside: number; epicMs: number; milestoneId: number | null }[];
}

/**
 * The values of the tasks and the epics merged, from the runs' own kept figures. An epic's cost is its own and all its
 * subtasks'; its time runs from its start to done, a task's is the time its agents worked. No cost holds a backlog planner
 * turn. `runs` are the merged runs of the range: the top-level runs done in it and their subtasks.
 */
export function unitValuesOf(runs: UnitRun[]): UnitValues {
  const insideOf = new Map<number, UnitRun[]>();
  for (const run of runs) {
    if (run.parentRunId !== null) insideOf.set(run.parentRunId, [...(insideOf.get(run.parentRunId) ?? []), run]);
  }
  return {
    tasks: tasksOf(runs).map((run) => ({
      usd: run.spentUsd,
      workMs: taskMs(run.id, () => run.activeMs),
      returns: run.returns,
      milestoneId: run.milestoneId,
      ofEpic: run.parentRunId !== null,
    })),
    epics: countedRunsOf(runs)
      .filter(({ run, ids }) => ids.length > 1 && endedBy(run) === 'merged')
      .map(({ run }) => ({
        usd: run.spentUsd + run.subtasksUsd,
        tasksInside: (insideOf.get(run.id) ?? []).filter((sub) => endedBy(sub) !== 'skipped').length,
        epicMs: epicMs(run) ?? 0,
        milestoneId: run.milestoneId,
      })),
  };
}

function dollars(values: number[]): number {
  return (median(values.map((usd) => Math.round(usd * 100))) ?? 0) / 100;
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
