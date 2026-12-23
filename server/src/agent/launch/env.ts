import { join } from 'path';
import type { AppConfig } from '../../config/env/env';
import { resolveRepoRoot } from '../../config/env/repo-root';
import type { Clock } from '../../core/clock';
import type { AgentRuntime } from '../../integrations/agent-runtime/agent-runtime';

/** The credential a launch resolved: the env entry, and the login it belongs to (null for the server's env). */
interface LaunchCredential {
  name: string;
  value: string;
  owner: string | null;
}

/** The env one agent launch hands to its container: the model credential of its runtime. */
export class AgentLaunchEnv {
  constructor(private readonly clock: Clock) {}

  /** The env entry that carries the runtime's model credential. */
  async credential(
    runtime: AgentRuntime,
    credential: LaunchCredential,
    env: AppConfig['env'],
  ): Promise<{ name: string; value: string }> {
    const dataDir = join(resolveRepoRoot(env.SWARMLOOP_ROOT, __dirname), 'data');
    return { name: credential.name, value: await runtime.launchValue(credential, { dataDir, clock: this.clock }) };
  }
}
