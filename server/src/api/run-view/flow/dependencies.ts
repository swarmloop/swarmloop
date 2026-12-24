import type { RunEntity } from '../../../history/entities';
import type { RunRow } from '../../../history/runs/reads/listed-runs';
import type { RunDependencyRepository } from '../../../history/runs/dependencies/run-dependency.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import { statusOf } from '../../../history/backlog/task-rows';
import { settled } from '../../../contract/steps/subtask';
import type { RunDependencyChip } from '../../../contract/views/run-brief';

async function chipsOf(runs: RunRepository, ids: readonly number[] | undefined): Promise<RunDependencyChip[]> {
  const found = await Promise.all((ids ?? []).map((id) => runs.findById(id)));
  return found
    .filter((run): run is RunEntity => run !== null)
    .map((run) => ({ key: run.key, slug: run.taskId ?? '', merged: settled({ status: statusOf(run) }) }));
}

/** The runs `run` waits for and the runs that wait for it, as chips, in run id order. */
export async function dependencyChips(
  dependencies: RunDependencyRepository,
  runs: RunRepository,
  run: RunRow,
): Promise<{ dependsOn: RunDependencyChip[]; neededBy: RunDependencyChip[] }> {
  const [dependsOn, neededBy] = await Promise.all([
    dependencies.dependenciesOf([run.id]),
    dependencies.dependentsOf([run.id]),
  ]);
  return { dependsOn: await chipsOf(runs, dependsOn.get(run.id)), neededBy: await chipsOf(runs, neededBy.get(run.id)) };
}
