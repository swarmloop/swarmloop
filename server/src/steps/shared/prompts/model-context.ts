import type { StoredModels } from '../../../agent/models/stored-models';
import { RUNTIME_NAMES, type RuntimeName } from '../../../integrations/agent-runtime/agent-runtime.registry';

function isRuntimeName(name: string): name is RuntimeName {
  return (RUNTIME_NAMES as readonly string[]).includes(name);
}

/** The context window of a model in tokens, as the daily refresh stored it, or null when the runtime or the model is unknown. */
export async function modelContextTokens(
  models: Pick<StoredModels, 'contextTokens'>,
  runtime: string | null,
  model: string,
): Promise<number | null> {
  return runtime !== null && isRuntimeName(runtime) ? models.contextTokens(runtime, model) : null;
}
