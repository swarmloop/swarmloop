import { helperFor } from '../../../config/agents/agents';
import type { AgentRunInput } from '../../../agent/run/input';
import type { AgentLaunchRequest } from './agent-launch-request';
import { readerPrompt } from '../prompts/skill-prompt';
import { agentImageNote, environmentNote, withEnvironment } from '../../../environment/project/note';
import { environmentMount } from '../../../environment/project/preparation';
import type { AgentEnvironment, EnvironmentInput, ServicesConfig } from '../../../environment/project/types';
import type { ProjectEnvironments } from '../../../environment/project/environments';
import type { ServicesScope } from '../../../environment/services/with-services';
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
  /** The services of the environment's config, which run beside the agent. Absent without a project launch or services. */
  services?: ServicesConfig;
  /** The worktree of the environment's repository, where the services read their files. Set with `services`. */
  servicesWorktree?: string;
}

/**
 * Where an implementation agent works. With a project image it runs in it and checks its own work. Without one (no
 * environment, or an image that does not build under a run that changes it) it stays in the agent image with local
 * execution limits, and the checks are the first proof. The record's hosts and network apply either way.
 * `servicesRun` is false for a launch that starts none of the project's services (a conflict's), so its note says they
 * are not running beside it.
 */
export async function agentWorkplace(
  environments: Pick<ProjectEnvironments, 'prepare'>,
  input: EnvironmentInput,
  prompt: string,
  servicesRun = true,
): Promise<AgentWorkplace> {
  const environment = await environments.prepare(input);
  const executionRules = environment?.launch ? environmentNote(environment.record, servicesRun) : agentImageNote();
  const extra = environment?.record.config.network === 'setup' ? [] : (environment?.record.config.hosts?.agent ?? []);
  return {
    prompt: withEnvironment(prompt, executionRules),
    executionRules,
    ...(environment?.launch ? { project: environment.launch } : {}),
    ...servicesOf(environment, input),
    allowHosts: environment?.record.config.network === 'setup' ? [] : packageRegistries(extra),
    ...(environment && extra.length > 0 ? { manifestHosts: { hosts: extra, origins: environment.origins ?? [] } } : {}),
  };
}

/** The services that run beside the agent and the worktree they read their files from; nothing without a project launch. */
function servicesOf(
  environment: AgentEnvironment | null,
  input: EnvironmentInput,
): Pick<AgentWorkplace, 'services' | 'servicesWorktree'> {
  const services = environment?.launch ? environment.record.config.services : undefined;
  if (!environment || !services) {
    return {};
  }
  const worktree = environmentMount(input.mounts, environment.record.repo)?.hostPath;
  return { services, ...(worktree ? { servicesWorktree: worktree } : {}) };
}

/** The project launch for the runtime of another agent, for a launch that moves to one after a provider limit. */
export function projectFor(
  environments: Pick<ProjectEnvironments, 'prepare'>,
  input: EnvironmentInput,
): (runtime: RuntimeName) => Promise<ProjectLaunch | undefined> {
  return async (runtime) => (await environments.prepare({ ...input, runtime }))?.launch;
}

/** The launch of the agent with its services' network, hosts, env and volumes; a re-prepared launch of another runtime gets the same. */
export function withServicesOn(
  launch: { project?: ProjectLaunch; projectFor?: (runtime: RuntimeName) => Promise<ProjectLaunch | undefined> },
  scope: ServicesScope,
): { project?: ProjectLaunch; projectFor?: (runtime: RuntimeName) => Promise<ProjectLaunch | undefined> } {
  const { project, projectFor: reproject } = launch;
  return {
    project: project && { ...project, services: scope.launch },
    projectFor:
      reproject &&
      (async (runtime) => {
        const moved = await reproject(runtime);
        return moved && { ...moved, services: scope.launch };
      }),
  };
}

/**
 * The helper of the runtime that runs this launch, as the runtime interface takes it. Nothing when there is none, and
 * nothing for a launch with no tools: it answers from what it was told and has nothing to read. The agent keeps all its
 * read tools; the helper gets the reader's skill as its instructions.
 */
export function helperInput(request: AgentLaunchRequest): Pick<AgentRunInput, 'helper'> {
  const helper = request.tools === 'none' ? undefined : helperFor(request.helpers, request.runtime);
  if (!helper) {
    return {};
  }
  return {
    helper: { model: helper.model, ...(helper.effort ? { effort: helper.effort } : {}), prompt: readerPrompt() },
  };
}
