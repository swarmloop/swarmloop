import { credentialFor, runtimesNamingEffort } from '../../config/agents/agents';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { RUNTIME_NAMES, runtimeFor, type RuntimeName } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { StoredModels } from './stored-models';

/** The credential the env holds for a runtime, or null when it holds none: that is a readiness item, not a failure. */
export function envCredential(
  env: Parameters<typeof credentialFor>[0],
  name: RuntimeName,
): { name: string; value: string } | null {
  try {
    return credentialFor(env, name);
  } catch {
    return null;
  }
}

/**
 * Start-up of every process that resolves agents (API and CLI). Each stored model list goes to its runtime, so a level
 * saved earlier still counts. A runtime the env agents name, whose levels depend on a list and whose credential the env
 * holds, must have one stored: the failure names the runtime. A runtime with no model list, or none the env can read
 * (its key is only in Connections), needs none at the start.
 */
export async function warmModelLists(
  env: Parameters<typeof runtimesNamingEffort>[0] & Parameters<typeof credentialFor>[0],
  stored: StoredModels,
): Promise<void> {
  for (const name of RUNTIME_NAMES) {
    const output = await stored.modelList(name);
    if (output.trim() !== '') {
      runtimeFor(name).useModelList(output);
    }
  }
  for (const name of runtimesNamingEffort(env)) {
    const listed = runtimeFor(name).modelListArgs() !== null && envCredential(env, name) !== null;
    if (listed && (await stored.modelList(name)).trim() === '') {
      throw new SwarmloopError(
        `agents of ${name} run at a level, but its models cannot be read: no model list is stored for ${name} yet`,
      );
    }
  }
}
