/** A run that holds a task id: the key of `runs.task_id`, scoped by the caller to one backlog or one parent. */
interface TaskRun {
  id: number;
  taskId: string | null;
}

/** A dependency row: `runId` waits for `dependsOnRunId`. */
interface DependencyLink {
  runId: number;
  dependsOnRunId: number;
}

/**
 * The one rule that turns the task ids a run depends on into dependency rows, by the runs that hold them. An id no run
 * holds is skipped, so is the run itself, and an id named twice gives one row. Backlog tasks and subtasks both use it.
 */
export function dependencyLinks(runId: number, taskIds: readonly string[], runs: readonly TaskRun[]): DependencyLink[] {
  const byTask = new Map(runs.flatMap((run) => (run.taskId === null ? [] : [[run.taskId, run.id] as const])));
  const targets = new Set<number>();
  for (const taskId of taskIds) {
    const target = byTask.get(taskId);
    if (target !== undefined && target !== runId) targets.add(target);
  }
  return [...targets].map((dependsOnRunId) => ({ runId, dependsOnRunId }));
}
