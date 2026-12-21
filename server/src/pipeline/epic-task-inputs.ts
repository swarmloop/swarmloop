import type { RunEta } from '../contract/views/eta';
import type { Subtask, TaskRunState } from '../contract/steps/subtask';
import type { TaskInput } from '../eta/eta.types';
import { taskInputs } from '../eta/task-inputs';
import { storedEta, type EpicTaskRun } from '../history/kept-figures/run-eta.store';
import { taskRunStateOf } from '../history/run-state';

/**
 * The tasks of an epic's plan as its estimate reads them at `now`, from the stored state and estimate of each subtask
 * run, by task id: a task with no run has neither, so it is waiting.
 */
export function epicTaskInputs(plan: readonly Subtask[], runs: readonly EpicTaskRun[], now: number): TaskInput[] {
  const states = new Map<string, TaskRunState>();
  const etas = new Map<string, RunEta>();
  for (const run of runs) {
    if (!run.taskId) continue;
    states.set(run.taskId, taskRunStateOf(run));
    const eta = storedEta(run.eta, now);
    if (eta) etas.set(run.taskId, eta);
  }
  return taskInputs(plan, states, etas);
}
