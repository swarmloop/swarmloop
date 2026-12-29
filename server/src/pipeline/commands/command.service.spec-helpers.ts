import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { seededBoot } from '../../api/runs-boot.spec-helpers';
import { backgroundWork } from '../../core/runtime/background-work';

/** The commands the test started end before the app closes, so none queries a closed database. */
export async function closed(testApp: Awaited<ReturnType<typeof app>>): Promise<void> {
  await backgroundWork.settled();
  await testApp.close();
}

export async function app(name: string, env: Record<string, string> = {}) {
  return seededBoot(await mkdtemp(join(tmpdir(), `swarmloop-command-${name}-`)), undefined, undefined, env);
}

export const started = { key: 'proj-1', status: 'started' };
