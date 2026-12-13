import { boot } from '../testing/runs.spec-helpers';
import { seedMigratedDatabase } from '../testing/migrated-database.spec-helpers';
import { AgentStepRepository } from '../history/visits/agent-step.repository';

type BootArguments = Parameters<typeof boot>;

/** Boots the runs test module on a database copied from the migrated template, so no migration runs per test. */
export async function seededBoot(
  root: string,
  pipeline?: BootArguments[1],
  folders?: BootArguments[2],
  env?: BootArguments[3],
) {
  seedMigratedDatabase(root);
  return boot(root, pipeline, folders, env);
}

/** Records `count` launches of a step of a run on the booted app's database. */
export async function countLaunches(
  app: Awaited<ReturnType<typeof seededBoot>>,
  key: string,
  step: string,
  count: number,
): Promise<void> {
  const steps = app.get(AgentStepRepository);
  for (let launch = 0; launch < count; launch += 1) {
    await steps.countLaunch(key, step);
  }
}
