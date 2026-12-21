import type { RunEta } from '../contract/views/eta';
import { shownTaskState, type Subtask, type TaskRunState } from '../contract/steps/subtask';
import type { TaskInput } from './eta.types';

/** The own run of each task, by task id, as far as its shown state needs it. */
export type TaskStates = ReadonlyMap<string, TaskRunState>;

/** The stored estimate of each task's own run, by task id; a run with none is left out. */
export type TaskEtas = ReadonlyMap<string, RunEta>;

/** The tasks of a plan as the estimate reads them: each one's shown status, its dependencies and its stored estimate. */
export function taskInputs(plan: readonly Subtask[], states: TaskStates, etas: TaskEtas): TaskInput[] {
  return plan.map((task) => {
    const eta = etas.get(task.id);
    return {
      id: task.id,
      status: shownTaskState(task, states.get(task.id)),
      depends: task.depends,
      ...(eta ? { eta } : {}),
    };
  });
}
