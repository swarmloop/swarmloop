import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import type { StepName } from '../../../contract/steps/steps';
import { isSubtask } from '../../../contract/steps/subtask';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { StepEventLog } from '../../../history/documents/step-event.log';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import {
  implementation,
  type ImplementationResult,
} from '../../../agent-result/definitions/implementation/implementation';
import { resultPromptFor } from '../../../agent-result/result-prompt';
import { withEnvironment } from '../../../environment/project/note';
import { staleRepos, type StoredOrigins } from '../../pipeline/report/report';
import { pipelineRefRepos } from '../../pipeline/delivery/ref-repos';
import { ARTIFACTS } from '../../contract/artifacts';
import type { Issue, StepResult } from '../../contract/step-contract';
import type { ModelStepContext } from '../../agent-step';
import type { StarterExchange } from '../../shared/starters/starter-exchange';
import { recordUnfixed, textDocument } from '../../shared/visits/handoff';
import { correctedPlan, renderSummary } from '../../plan/record';

/** The visit summary of a CI rerun after an unchanged pipeline failure; the agent's own explanation follows it. */
const UNFIXED_RERUN = 'pipeline failure left unchanged, CI rerun: ';
const NO_EXPLANATION = 'the agent gave no explanation';

/** What a pipeline return whose first answer left the files unchanged needs from the implement visit. */
interface UnchangedReturn {
  ctx: ModelStepContext;
  documents: DocumentRepository;
  events: StepEventLog;
  step: StepName;
  /** The visit's exchange: a part's repeated failure goes to its planner through it. */
  exchange: StarterExchange;
  requirements: string;
  /** The checklist before this visit, and the corrected one the answers sent so far. */
  items: string[];
  plan: string[] | undefined;
  notes: string | null;
  issues: Issue[];
  unfixed: Set<string>;
  mounts: SandboxMount[];
  /** The stored origins of the checkouts, which name the project of each mount. */
  origins: StoredOrigins;
  /** What the retry launch shares with the first one: mounts, hosts and the project. */
  workplace: Omit<Parameters<ModelStepContext['launch']>[0], 'prompt'>;
  executionRules: string;
  unchanged: () => Promise<boolean>;
  assertUncommitted: () => Promise<void>;
}

/** The step stopped here, or goes on with the answer of the retry and the checklist the answers corrected so far. */
type UnchangedOutcome = { stop: StepResult } | { value: ImplementationResult; plan: string[] | undefined };

/** What a part asks its planner when a failed job repeats: the job, the agent's explanation and the rule that a file no task lists is the part's. */
function unownedFailureQuestion(title: string, explanation: string): string {
  return `${title} failed twice on the same commit and the agent changed nothing: ${explanation}. A failed job in a file that no task of the epic lists is given to this task: give it the file with changeTask files, and it fixes the cause there.`;
}

/**
 * A pipeline return the first answer left unchanged on disk: a failure that repeats on the same commit goes to the planner of a
 * part and waits for a person in a top run, any other gets one more turn, and when that leaves the files unchanged too, CI runs
 * again on the same commit.
 */
export async function retryUnchangedPipeline(
  input: UnchangedReturn,
  first: ImplementationResult,
): Promise<UnchangedOutcome> {
  const { ctx } = input;
  const pipelineRef = await ctx.reread(ARTIFACTS.pipelineRef);
  const repeated = input.issues.find((issue) => input.unfixed.has(issue.id));
  if (repeated) {
    const stale = await staleRepos(pipelineRef, input.mounts, input.origins);
    if (stale.length > 0) {
      return { stop: staleJump(ctx, stale) };
    }
    const explanation = await previousExplanation(input.events, ctx.opened.run.id, input.step);
    if (isSubtask(ctx.opened.run)) {
      const asked = await input.exchange.act(
        ctx,
        { question: unownedFailureQuestion(repeated.title, explanation) },
        { step: input.step, route: 'chat', mayAsk: true, outputs: [] },
      );
      if (asked.wait) {
        return { stop: asked.wait };
      }
    }
    const line = `${ctx.opened.startedAt} ${repeated.title} failed twice on the same commit and the agent changed nothing: ${explanation}. A person fixes it and presses Resume, or gives instructions and presses Replay.`;
    return {
      stop: { route: { to: 'wait', code: ERROR_CODES.PIPELINE_UNFIXED, reason: line }, summary: line, outputs: [] },
    };
  }
  const answered = await ctx.launch({
    ...input.workplace,
    prompt: withEnvironment(
      `The pipeline failure still stands and the files are unchanged.\n\n${input.notes?.trim() ?? ''}\n\n${resultPromptFor(implementation, implementation.name)}`,
      input.executionRules,
    ),
    result: implementation,
  });
  await input.assertUncommitted();
  const value = answered.resultValue as ImplementationResult;
  const plan = value.plan?.length ? value.plan : input.plan;
  if (!(await input.unchanged())) {
    return {
      value: {
        ...value,
        implementation: value.implementation.length > 0 ? value.implementation : first.implementation,
      },
      plan,
    };
  }
  const stale = await staleRepos(pipelineRef, input.mounts, input.origins);
  if (stale.length > 0) {
    return { stop: staleJump(ctx, stale) };
  }
  const explanation = renderSummary(value.summary, []).trim() || NO_EXPLANATION;
  await recordUnfixed(input.documents, ctx.opened.run, input.issues, pipelineRef);
  return {
    stop: rerunResult(input, plan, explanation, await pipelineRefRepos(pipelineRef, input.mounts, input.origins)),
  };
}

/** A failed pipeline that ran on an older commit than the run's head needs no change: commit publishes and CI runs on the current one. */
function staleJump(ctx: ModelStepContext, stale: string[]): StepResult {
  return {
    route: { to: 'jump', step: 'commit' },
    summary: `${ctx.opened.startedAt} no change needed: the failed pipeline ran on an older commit`,
    outputs: [],
    visit: { documents: [textDocument(ARTIFACTS.ciRerun.kind, `${stale.join('\n')}\n`)] },
  };
}

/** The explanation the agent gave on the CI rerun the last implement visit asked for. */
async function previousExplanation(events: StepEventLog, runId: number, step: StepName): Promise<string> {
  let last = '';
  let after = 0;
  for (;;) {
    const page = await events.page(runId, { step, after });
    for (const event of page.events) {
      if (event.kind === 'attempt.finished' && event.summary.startsWith(UNFIXED_RERUN)) {
        last = event.summary.slice(UNFIXED_RERUN.length).trim();
      }
    }
    if (page.next === null) {
      return last || NO_EXPLANATION;
    }
    after = page.next;
  }
}

/** A pipeline failure the retry left unchanged on disk: CI runs the failed jobs again on the same commit. */
function rerunResult(
  input: UnchangedReturn,
  plan: string[] | undefined,
  explanation: string,
  repos: string[],
): StepResult {
  const corrected = correctedPlan(input.requirements, plan, input.items);
  const documents = [
    textDocument(ARTIFACTS.ciRerun.kind, `${repos.join('\n')}\n`),
    ...(corrected ? [textDocument(ARTIFACTS.requirements.kind, corrected.requirements)] : []),
  ];
  return {
    route: { to: 'jump', step: 'commit' },
    summary: `${input.ctx.opened.startedAt} ${UNFIXED_RERUN}${explanation}`,
    outputs: [],
    handoff: corrected?.handoff,
    visit: { documents },
  };
}
