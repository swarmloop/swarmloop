import type { RunEta } from '../../contract/views/eta';
import type { Subtask } from '../../contract/steps/subtask';
import { taskInputs, type TaskEtas, type TaskStates } from '../../eta/task-inputs';

/**
 * The estimate of each running, waiting or pending task of the plan that has a run, by task id: the stored one of its
 * run. A task with no run, or whose run has none, has none; a task that waits for a person has WAITS_FOR_YOU.
 */
export function taskEtas(plan: readonly Subtask[], states: TaskStates, etas: TaskEtas): Map<string, RunEta> {
  const shown = new Map<string, RunEta>();
  for (const task of taskInputs(plan, states, etas)) {
    if (task.status !== 'running' && task.status !== 'waiting' && task.status !== 'pending') {
      continue;
    }
    if (states.has(task.id) && task.eta) {
      shown.set(task.id, task.eta);
    }
  }
  return shown;
}
