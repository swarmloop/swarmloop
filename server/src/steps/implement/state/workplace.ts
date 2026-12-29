import { checkoutSnapshot, featureHeads, worktreeSnapshot } from '../../../git/worktree-git';
import { git } from '../../../git/git';
import type { PerRepo } from '../../../git/per-repo';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { EnvironmentService } from '../../../environment/environment.service';
import type { StepName } from '../../../contract/steps/steps';
import type { RuntimeName } from '../../../integrations/agent-runtime/runtime-name';
import type { ModelStepContext } from '../../agent-step';
import { agentWorkplace, projectFor } from '../../shared/agent-start/agent-environment';
import { plannedFiles } from '../../shared/planning/current-plan';
import { writtenMounts } from '../../shared/git-work/repository-access';

type Workplace = Awaited<ReturnType<typeof agentWorkplace>>;
type Place = Parameters<typeof projectFor>[1];

/**
 * The head each mount is left at: the feature branch's head of a written repository, checked by featureHeads, and the
 * head of a read-only copy, which stands detached at main and is never checked against a branch. A project's services
 * build from every copy at the commit the step started on.
 */
export async function stepHeads(mounts: SandboxMount[], branch: PerRepo<string>): Promise<Map<string, string>> {
  const heads = await featureHeads(writtenMounts(mounts), branch);
  for (const mount of mounts) {
    if (mount.scratch) heads.set(mount.hostPath, await git(['-C', mount.hostPath, 'rev-parse', 'HEAD']));
  }
  return heads;
}

/** What the agent is launched with, and the state to compare against afterwards. */
export interface OpenWorkplace extends Workplace {
  heads: Awaited<ReturnType<typeof featureHeads>>;
  place: Place;
  reproject: ReturnType<typeof projectFor>;
  snapshot: typeof worktreeSnapshot;
  before: string;
  sameWorkplace: {
    mounts: SandboxMount[];
    allowHosts: Workplace['allowHosts'];
    manifestHosts: Workplace['manifestHosts'];
    project: Workplace['project'];
    projectFor: ReturnType<typeof projectFor>;
    instructionsFor: (runtime: RuntimeName) => string;
  };
}

/** Where the implement agent works: its prompt with the environment, the mounts it sees, and the state before it ran. */
export async function openWorkplace(
  environments: EnvironmentService,
  ctx: ModelStepContext,
  step: StepName,
  setup: {
    mounts: SandboxMount[];
    runtime: RuntimeName;
    branch: PerRepo<string>;
    basePrompt: string;
    instructionsFor: (runtime: RuntimeName) => string;
    documents: DocumentRepository;
  },
): Promise<OpenWorkplace> {
  const { mounts, runtime, branch, basePrompt, instructionsFor, documents } = setup;
  const { key } = ctx.opened.run;
  const heads = await stepHeads(mounts, branch);
  const files = await plannedFiles(documents, key);
  const place = { run: ctx.opened.run, key, step, mounts, runtime, samples: ctx.samples, peaks: ctx.peaks, files };
  const reproject = projectFor(environments, place);
  const { prompt, project, allowHosts, manifestHosts, executionRules, services, servicesWorktree } =
    await agentWorkplace(environments, place, basePrompt);
  const snapshot = ctx.opened.run.targetPath ? checkoutSnapshot : worktreeSnapshot;
  const before = await snapshot(writtenMounts(mounts));
  const sameWorkplace = { mounts, allowHosts, manifestHosts, project, projectFor: reproject, instructionsFor };
  return {
    heads,
    place,
    reproject,
    prompt,
    project,
    allowHosts,
    manifestHosts,
    executionRules,
    services,
    servicesWorktree,
    snapshot,
    before,
    sameWorkplace,
  };
}
