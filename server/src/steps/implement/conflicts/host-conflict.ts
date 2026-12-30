import { root } from '../../../history/files/run-paths';
import { writtenMounts } from '../../shared/git-work/repository-access';
import {
  rebaseResolution,
  type RebaseResolutionResult,
} from '../../../agent-result/definitions/implementation/rebase-resolution';
import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import { agentWorkplace, projectFor } from '../../shared/agent-start/agent-environment';
import { plannedFiles } from '../../shared/planning/current-plan';
import { ARTIFACTS } from '../../contract/artifacts';
import type { StepResult } from '../../contract/step-contract';
import type { ModelStepContext } from '../../agent-step';
import { hostConflictPrompt } from '../implement.prompts';
import { resolvedResult, type RebaseDeps } from './rebase-resolved';
import { takeAnswers } from '../asking/question';

/** The base tips the run recorded as `<repo>@<sha>`, sorted, or 'unknown' when none is recorded. */
function baseText(tips: Record<string, string> | null): string {
  const entries = Object.entries(tips ?? {}).map(([repo, sha]) => `${repo}@${sha}`);
  return entries.length > 0 ? entries.sort().join(', ') : 'unknown';
}

/**
 * The server moved the branch onto its base and git found no conflict, yet the code host reports one. The conflict
 * agent changes the branch's files once; the result then goes to checks or code review like any resolved conflict.
 */
export async function settleHostConflict(
  deps: RebaseDeps,
  requirements: string,
  ctx: ModelStepContext,
  allNames: string[],
  text: string,
  answers: PlanChatEntry[] = [],
): Promise<StepResult> {
  const { run } = ctx.opened;
  const names = await deps.access.written(run, allNames);
  const mounts = await deps.access.mounts(run, root(deps.config), run.key, allNames, run.targetPath);
  const place = {
    run,
    key: run.key,
    step: deps.step,
    mounts,
    runtime: deps.runtime,
    samples: ctx.samples,
    peaks: ctx.peaks,
    files: await plannedFiles(deps.documents, run.key),
  };
  const workplace = await agentWorkplace(
    deps.environments,
    place,
    `${hostConflictPrompt({ repos: names, conflict: text, requirements, base: baseText(run.baseTips), answers })}\n`,
    false,
  );
  const resolved = await ctx.launch({
    ...workplace,
    projectFor: projectFor(deps.environments, place),
    mounts,
    resume: false,
    result: rebaseResolution,
  });
  await takeAnswers(deps.chat, run.key, answers);
  await ctx.write(ARTIFACTS.rebaseResolutionResult, resolved.resultValue as RebaseResolutionResult);
  return resolvedResult(deps, ctx, writtenMounts(mounts), '- resolved the conflict the code host reported\n');
}
