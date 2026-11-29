import type { RunSummary } from '@contract/api';
import { needsPerson } from '@contract/states/state-words';
import { orderTasks, taskGroup } from '@contract/steps/task-order';
import { runTaskStatus } from '@contract/steps/subtask';
import type { SubtaskStatus } from '@contract/steps/subtask';
import { runWord } from '../../run';

/** The plan status of a task run: the server's when the task is in the plan, else the one its own run's state gives it. */
export function statusOf(run: RunSummary): SubtaskStatus {
  return run.task ? run.task.status : runTaskStatus(run);
}

/** The tasks of an epic in the shared order: plan order first, tasks outside the plan last in the incoming order. */
export function orderedTasks(tasks: RunSummary[]): { open: RunSummary[]; settled: RunSummary[] } {
  const planned = tasks.filter((run) => run.task).sort((a, b) => (a.task?.index ?? 0) - (b.task?.index ?? 0));
  const unplanned = tasks.filter((run) => !run.task);
  return orderTasks([...planned, ...unplanned], (run) =>
    taskGroup(statusOf(run), needsPerson(run.state, run.stateReason)),
  );
}

/** How many tasks are in each status: the plan's counts, or the listed task runs when the payload has none. */
export function taskCountsOf(parent: RunSummary, tasks: RunSummary[]): Partial<Record<SubtaskStatus, number>> {
  if (parent.taskCounts) {
    return parent.taskCounts;
  }
  const counts: Partial<Record<SubtaskStatus, number>> = {};
  for (const run of tasks) {
    const status = statusOf(run);
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return counts;
}

/** Whether a listed task needs a person or has failed: the group then opens by itself. */
export function needsLook(run: RunSummary): boolean {
  const tone = runWord(run).tone;
  return tone === 'person' || tone === 'error';
}
