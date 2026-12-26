import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { RunRepository } from '../../history/runs/run.repository';
import { boot, featureTree, reply, result, seed, writeEnv } from '../implement/implement.step.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';

export const failure =
  'billing-api: required check failed (exit 1):\n$ npm run lint\nerror: no-unused-vars\n\n' +
  'billing-api: required check failed (exit 2):\n$ npm run typecheck\nCannot find module ../shared/repo-names';

export async function booted(key: string) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-checks-'));
  await writeEnv(root);
  featureTree(root, key, 'billing-api');
  const agent = jest.fn().mockResolvedValue(result(reply));
  const app = await boot(root, agent);
  await seed(app, key, 'approve');
  const runs = app.get(RunRepository);
  const run = (await runs.findRun(key))!;
  run.currentStep = 'checks';
  await storeRun(runs, run);
  return { app, runs, agent, root };
}
