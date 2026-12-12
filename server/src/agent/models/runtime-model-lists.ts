import { runtimesNamingEffort } from '../../config/agents/agents';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { RUNTIME_NAMES, runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { StoredModels } from './stored-models';

/**
 * Start-up of every process that resolves agents (API and CLI). Each stored model list goes to its runtime, so a level
 * saved earlier still counts. A runtime the env agents name, whose levels depend on a list, must have one stored: the
 * failure names the runtime. A runtime with no model list needs none.
 */
export async function warmModelLists(
  env: Parameters<typeof runtimesNamingEffort>[0],
  stored: StoredModels,
): Promise<void> {
  for (const name of RUNTIME_NAMES) {
    const output = await stored.modelList(name);
    if (output.trim() !== '') {
      runtimeFor(name).useModelList(output);
    }
  }
  for (const name of runtimesNamingEffort(env)) {
    if (runtimeFor(name).modelListArgs() !== null && (await stored.modelList(name)).trim() === '') {
      throw new SwarmloopError(
        `agents of ${name} run at a level, but its models cannot be read: no model list is stored for ${name} yet`,
      );
    }
  }
}
