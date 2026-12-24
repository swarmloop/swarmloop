import type { BacklogTaskRecord } from '../../history/backlog/writers';
import type { RunRepository } from '../../history/runs/run.repository';
import { epicsAbove } from '../../history/runs/subtasks/epics-above';

/** The keys of the runs of a backlog's tasks: the runs the planner talks to and the attachments of a task reach. */
export function taskRunKeys(tasks: readonly Pick<BacklogTaskRecord, 'runKey'>[]): Set<string> {
  return new Set(tasks.flatMap(({ runKey }) => (runKey === null ? [] : [runKey])));
}

/**
 * True when the run is one of the task runs, or lies below one: an epic above it is a task run. The epics above are read
 * through `epicsAbove`, which ends at a chain that loops back.
 */
export async function isTaskRunOrBelow(
  runs: Pick<RunRepository, 'findRun' | 'findById'>,
  runKey: string,
  taskRuns: ReadonlySet<string>,
): Promise<boolean> {
  if (taskRuns.has(runKey)) return true;
  const run = await runs.findRun(runKey);
  return run !== null && (await epicsAbove(runs, run)).some((epic) => taskRuns.has(epic.key));
}
