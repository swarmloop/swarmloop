import { mkdirSync } from 'fs';
import { join } from 'path';
import { sandboxModelLister } from '../agent/models/model-list';
import { warmModelLists } from '../agent/models/runtime-model-lists';
import { credentialFor } from '../config/agents/agents';
import type { AppConfig } from '../config/env/env';
import { resolveRepoRoot } from '../config/env/repo-root';
import type { Clock } from '../core/clock';
import type { SandboxService } from '../sandbox/sandbox.service';

/**
 * Gives each runtime its model list before agents are resolved: the root, the `worktrees` mount and the lister are the
 * same in every process. Only runtimes whose env agents name a level read their CLI.
 */
export async function warmRuntimeModelLists(
  env: AppConfig['env'],
  sandbox: SandboxService,
  clock: Clock,
): Promise<void> {
  const root = resolveRepoRoot(env.SWARMLOOP_ROOT, __dirname);
  const mount = { hostPath: join(root, 'worktrees'), containerPath: '/work' };
  mkdirSync(mount.hostPath, { recursive: true });
  await warmModelLists(env, root, clock.now(), (runtime) => {
    try {
      return sandboxModelLister(sandbox, runtime, credentialFor(env, runtime.name), mount);
    } catch {
      return null;
    }
  });
}
