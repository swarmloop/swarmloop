import type { RunRow } from '../../../history/runs/reads/listed-runs';
import type { RunDependencyRepository } from '../../../history/runs/dependencies/run-dependency.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import { statusOf } from '../../../history/backlog/task-rows';
import { settled } from '../../../contract/steps/subtask';
import type { RunDependencyChip } from '../../../contract/views/run-brief';

/** The runs `run` waits for and the runs that wait for it, as chips, in run id order, from one read of the links and one of the runs. */
export async function dependencyChips(
  dependencies: RunDependencyRepository,
  runs: RunRepository,
  run: RunRow,
): Promise<{ dependsOn: RunDependencyChip[]; neededBy: RunDependencyChip[] }> {
  const links = await dependencies.linksOf(run.id);
  const found = new Map(
    (await runs.taskStateRows([...links.dependsOn, ...links.neededBy])).map((row) => [row.id, row]),
  );
  const chipsOf = (ids: readonly number[]): RunDependencyChip[] =>
    ids.flatMap((id) => {
      const chip = found.get(id);
      return chip ? [{ key: chip.key, slug: chip.taskId ?? '', merged: settled({ status: statusOf(chip) }) }] : [];
    });
  return { dependsOn: chipsOf(links.dependsOn), neededBy: chipsOf(links.neededBy) };
}
