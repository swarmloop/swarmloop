import { LOCAL_RUN_RULE } from '../prompts/skill-prompt';
import { environmentNote, withEnvironment } from '../../../environment/project/note';
import type { EnvironmentInput } from '../../../environment/project/types';
import type { ProjectEnvironments } from '../../../environment/project/environments';
import type { RuntimeName } from '../../../integrations/agent-runtime/runtime-name';
import { packageRegistries } from '../../../sandbox/launch/hosts';
import type { ManifestHosts, ProjectLaunch } from '../../../sandbox/launch/launch';

interface AgentWorkplace {
  prompt: string;
  /** Reuse the same execution policy for follow-up launches without preparing the environment again. */
  executionRules: string;
  project?: ProjectLaunch;
  /** Hosts besides the model API. A project that keeps the registries to its setup gives the agent none. */
  allowHosts: string[];
  /** The part of `allowHosts` that the project manifest added. Absent without `hosts.agent`. */
  manifestHosts?: ManifestHosts;
}

/**
 * Where an implementation agent works. With a project image it runs in it and checks its own work. Without one (no
 * environment, or an image that does not build under a run that changes it) it stays in the agent image with local
 * execution limits, and the checks are the first proof. The record's hosts and network apply either way.
 */
export async function agentWorkplace(
  environments: Pick<ProjectEnvironments, 'prepare'>,
  input: EnvironmentInput,
  prompt: string,
): Promise<AgentWorkplace> {
  const environment = await environments.prepare(input);
  const executionRules = environment?.launch ? environmentNote(environment.record) : LOCAL_RUN_RULE;
  const extra = environment?.record.config.network === 'setup' ? [] : (environment?.record.config.hosts?.agent ?? []);
  return {
    prompt: withEnvironment(prompt, executionRules),
    executionRules,
    ...(environment?.launch ? { project: environment.launch } : {}),
    allowHosts: environment?.record.config.network === 'setup' ? [] : packageRegistries(extra),
    ...(environment && extra.length > 0 ? { manifestHosts: { hosts: extra, origins: environment.origins ?? [] } } : {}),
  };
}

/** The project launch for the runtime of another agent, for a launch that moves to one after a provider limit. */
export function projectFor(
  environments: Pick<ProjectEnvironments, 'prepare'>,
  input: EnvironmentInput,
): (runtime: RuntimeName) => Promise<ProjectLaunch | undefined> {
  return async (runtime) => (await environments.prepare({ ...input, runtime }))?.launch;
}
