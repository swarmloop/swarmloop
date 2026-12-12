import type { StoredModels } from '../agent/models/stored-models';
import { warmModelLists } from '../agent/models/runtime-model-lists';
import type { AppConfig } from '../config/env/env';

/** Gives each runtime its stored model list before agents are resolved, the same in every process. */
export async function warmRuntimeModelLists(env: AppConfig['env'], stored: StoredModels): Promise<void> {
  await warmModelLists(env, stored);
}
