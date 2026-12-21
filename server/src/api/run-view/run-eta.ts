import type { RunEta } from '../../contract/views/eta';
import type { Subtask } from '../../contract/steps/subtask';
import type { EtaTable } from '../../eta/eta.types';
import { etaAfter } from '../../eta/run-eta';
import { SEED_RUN_MS } from '../../eta/seed';
import { taskInputs, type TaskEtas, type TaskStates } from '../../eta/task-inputs';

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
