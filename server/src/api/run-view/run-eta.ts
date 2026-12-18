import type { RunEta } from '../../contract/views/eta';
import { shownTaskState, type Subtask, type TaskRunState } from '../../contract/steps/subtask';
import { epicEta } from '../../eta/epic-eta';
import type { EtaTable, TaskInput } from '../../eta/eta.types';
import { etaAfter } from '../../eta/run-eta';
import { SEED_RUN_MS } from '../../eta/seed';

/** The own run of each task, by task id, as far as its shown state needs it. */
type TaskStates = ReadonlyMap<string, TaskRunState>;

/** The stored estimate of each task's own run, by task id; a run with none is left out. */
type TaskEtas = ReadonlyMap<string, RunEta>;

function taskInputs(plan: readonly Subtask[], states: TaskStates, etas: TaskEtas): TaskInput[] {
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

/**
 * The estimate of a run for every view, from the stored estimates of the run and of its tasks' runs: `undefined` when
 * it has none, `WAITS_FOR_YOU` when it waits for a person, `TAKES_LONGER` when it has run longer than every earlier
 * run. A run with a plan of tasks is an epic; its tasks are the plan's, each with its own run.
 */
export function runViewEta(
  own: RunEta | undefined,
  parentStep: string,
  plan: readonly Subtask[] | undefined,
  states: TaskStates,
  etas: TaskEtas,
  table: EtaTable,
  parallel: number,
  now: number,
): RunEta | undefined {
  if (!plan || plan.length === 0) {
    return own;
  }
  return epicEta(parentStep, own, taskInputs(plan, states, etas), table, parallel, new Date(now).toISOString());
}

/**
 * The estimate of each running, waiting or pending task of the plan, by task id: the stored one of its run, or the
 * whole-run number for a task not started. A task that waits for a person has WAITS_FOR_YOU.
 */
export function taskEtas(
  plan: readonly Subtask[],
  states: TaskStates,
  etas: TaskEtas,
  table: EtaTable,
  now: number,
): Map<string, RunEta> {
  const shown = new Map<string, RunEta>();
  for (const task of taskInputs(plan, states, etas)) {
    if (task.status !== 'running' && task.status !== 'waiting' && task.status !== 'pending') {
      continue;
    }
    const eta = states.has(task.id)
      ? task.eta
      : etaAfter(table.subtask.whole ?? SEED_RUN_MS, new Date(now).toISOString());
    if (eta) {
      shown.set(task.id, eta);
    }
  }
  return shown;
}
