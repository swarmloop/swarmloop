import { resumableChat } from '../../agent/run/session';
import { isSubtask } from '../../contract/steps/subtask';
import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { AgentStepRepository } from '../../history/visits/agent-step.repository';
import type { VisitRepository } from '../../history/visits/visit.repository';
import type { RuntimeName } from '../../integrations/agent-runtime/runtime-name';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { checkedRepoNames, mountsForStep } from '../../git/repo-names';
import { repositoryScreens } from '../../environment/screens/repository-screens';
import { completePlan, type PlanResult } from '../../agent-result/definitions/plan/plan';
import { planReplyFor, type PlanReplyResult } from '../../agent-result/definitions/plan/reply';
import { resultPromptFor } from '../../agent-result/result-prompt';
import type { StepResult } from '../contract/step-contract';
import type { ModelStepContext } from '../model-step-context';
import { ARTIFACTS } from '../contract/artifacts';
import { withAddedRepos } from '../follow-up';
import { implementedWithoutTasks } from '../shared/planning/amendment';
import { planErrors } from '../shared/planning/answer-checks/plan-errors';
import type { MechanismName } from '../shared/planning/answer-checks/mechanism-errors';
import type { PlanConversation } from '../shared/planning/plan-conversation';
import { replyEscalation } from '../shared/planning/reply-escalation';
import { designRulesOf, skillInstructionsFor } from '../shared/git-work/project-rules';
import { PLAN_EXECUTION_RULE } from '../shared/prompts/skill-prompt';
import { storedImpact, storedMechanisms } from '../shared/requirement-reads/research-reads';
import { storedGraph } from '../shared/subtasks/stored-graph';
import { appendImpact, appendMechanisms } from '../shared/visits/handoff';
import { readExchangeFacts, type ExchangeFacts } from '../shared/starters/exchange-facts';
import type { StarterExchange } from '../shared/starters/starter-exchange';
import { addTasksCheck, startedTasks, type TaskLimits } from './tasks';
import { planChatAddsTasks, planChatAmends, planChatFollowUp } from './plan.prompts';
import { readPlan } from './record';
import { handUpReply, tellParent } from './subtask-reply';

/** What the plan step answers a person's messages with. */
export interface MessageDeps {
  planChat: PlanChatStore;
  conversation: PlanConversation;
  documents: DocumentRepository;
  visits: VisitRepository;
  /** Where the plan chat's session is kept. */
  agentSteps: AgentStepRepository;
  /** The root the run's worktrees and chats live under. */
  root: string;
  /** The runtime the plan step runs the run's agent on. */
  runtimeOf: (run: RunEntity) => RuntimeName;
  /** The one place that acts on what a subtask's reply hands back. */
  exchange: StarterExchange;
  /** The run a subtask belongs to and the facts its replies are checked against as they are now; null for any other run. */
  parentOf: (run: RunEntity) => Promise<{ run: RunEntity; facts: ExchangeFacts } | null>;
}

/** The prompt with the added repositories and the rule every plan prompt ends with. */
export function finished(prompt: string, added: string | null): string {
  return `${withAddedRepos(prompt, added)}\n\n${PLAN_EXECUTION_RULE}`;
}

/**
 * What a message is asked and checked with: tasks only for a split run whose tasks started, an amendment for a run
 * that implemented. A subtask implemented once its own implement visit exists; its reply is checked against the facts of its epic.
 */
async function replyRoute(
  deps: MessageDeps,
  ctx: ModelStepContext,
  limits: TaskLimits,
  subtask: boolean,
  facts: ExchangeFacts,
  docs: readonly string[],
  mechanisms: MechanismName[],
) {
  const { run } = ctx.opened;
  const graph = await storedGraph(ctx);
  const adding = limits.maySplit && !subtask && startedTasks(graph.tasks).length > 0;
  const implemented =
    (await implementedWithoutTasks(deps.documents, deps.visits, run)) ||
    (subtask && (await deps.visits.hasAgentVisit(run.id, 'implement')));
  const followUp = adding
    ? planChatAddsTasks
    : implemented
      ? (messages: readonly { text: string }[], text: string) => planChatAmends(messages, text, subtask)
      : (messages: readonly { text: string }[], text: string) => planChatFollowUp(messages, text, subtask);
  return {
    asked: planReplyFor({ split: limits.maySplit, subtask, ...(adding ? { addTasksOnly: true } : {}) }),
    followUp,
    implemented,
    check: adding
      ? addTasksCheck(graph, limits, docs, mechanisms)
      : (value: unknown) => {
          const read = completePlan(value as Partial<PlanResult>);
          return [...planErrors(read, limits, subtask, mechanisms), ...deps.exchange.check(run, read, facts, 'plan')];
        },
  };
}

/** The stored research result's Impact and Mechanisms sections, and the mechanism list the plan check refuses names outside of. */
async function researchSections(ctx: ModelStepContext) {
  const research = await ctx.reread(ARTIFACTS.researchResult);
  return {
    mechanisms: research?.mechanisms ?? [],
    impact: storedImpact(research, await ctx.reread(ARTIFACTS.impact)),
    mechanismsText: storedMechanisms(research, await ctx.reread(ARTIFACTS.mechanisms)),
  };
}

/**
 * Marks the answered messages taken. A run without a parent first writes what the planner could not settle for the
 * person, as the pending escalation of its first message; the drive puts it to them.
 */
async function takeMessages(
  deps: MessageDeps,
  key: string,
  pending: readonly PlanChatEntry[],
  reply: PlanReplyResult,
  hasParent: boolean,
): Promise<void> {
  const escalation = hasParent ? null : replyEscalation(reply.escalate, pending[0], deps.conversation.clock.iso());
  if (escalation) await deps.planChat.appendEntry(key, escalation);
  await deps.planChat.markTaken(
    key,
    pending.map((message) => message.key),
  );
}

/** The plan role's instructions for the plan chat's launch, as the plan visit builds them: split and screens as the run has them. */
async function planInstructions(
  names: string[],
  mounts: SandboxMount[],
  split: boolean,
): Promise<(runtime: string) => string> {
  const screens = Boolean(mounts[0] && (await repositoryScreens(mounts[0].hostPath))?.environment);
  return skillInstructionsFor('plan', names, mounts, await designRulesOf(mounts), { split, screens });
}

/**
 * The messages a person sent are answered in the plan's own chat, with the reply the planner gives. Null when none is
 * waiting, or when there is no plan or no plan chat yet: the message then waits for the first plan, and plan-improve sends the run back.
 */
export async function answerMessages(deps: MessageDeps | null, ctx: ModelStepContext): Promise<StepResult | null> {
  const { run } = ctx.opened;
  if (!deps) return null;
  const { planChat, conversation } = deps;
  const pending = await planChat.pending(run.key);
  const chat =
    pending.length > 0 ? await resumableChat(deps.agentSteps, deps.root, run.key, 'plan', deps.runtimeOf(run)) : null;
  // The chat can exist before the first plan (research shares it): a message waits until there is a plan to change.
  if (!chat?.chatId || !readPlan(await ctx.reread(ARTIFACTS.requirements))) return null;
  const names = checkedRepoNames((await ctx.reread(ARTIFACTS.repos)) ?? []);
  const mounts = mountsForStep(deps.root, run.key, names, run.targetPath);
  const limits = await conversation.limits(run);
  const subtask = isSubtask(run);
  const parent = subtask ? await deps.parentOf(run) : null;
  const sections = await researchSections(ctx);
  const { asked, followUp, check, implemented } = await replyRoute(
    deps,
    ctx,
    limits,
    subtask,
    parent?.facts ?? (await readExchangeFacts(deps.documents, run, null)),
    await conversation.docs.ofRun(run.key),
    sections.mechanisms,
  );
  const received = chat.resultName ?? null;
  const reason = pending.map((message) => message.text.trim()).join('\n\n');
  // The reply streams to the person while the planner writes it, until its stored entry takes its place.
  const answered = await conversation.whileReplying(run.key, async () => {
    const launched = await ctx.launch({
      prompt: finished(
        appendMechanisms(
          appendImpact(followUp(pending, resultPromptFor(asked, received)), sections.impact),
          sections.mechanismsText,
        ),
        await ctx.reread(ARTIFACTS.addedRepos),
      ),
      mounts,
      instructionsFor: await planInstructions(names, mounts, limits.maySplit),
      result: asked,
      check,
      call: { purpose: 'answer-person' },
    });
    const reply = launched.resultValue as PlanReplyResult;
    return { reply, applied: await conversation.applyReply(ctx, reply, reason, sections.mechanisms) };
  });
  const { reply, applied } = answered;
  await takeMessages(deps, run.key, pending, reply, parent !== null);
  if (parent) {
    const author = pending.find((message) => message.author)?.author ?? null;
    await tellParent(deps, ctx, parent.run, { author, message: reason, reply: reply.reply });
    const wait = await handUpReply(deps, ctx, reply, implemented, applied.outputs);
    if (wait) return { ...wait, ...(applied.handoff ? { handoff: applied.handoff } : {}) };
  }
  // A reply that leaves a plan plan-improve already approved as it was has nothing new to check: the run goes on past it.
  const checked = readPlan(await ctx.reread(ARTIFACTS.requirements))?.decision === 'approve';
  return {
    route: applied.outputs.length === 0 && checked ? { to: 'jump', step: 'branch' } : { to: 'next' },
    summary: `${ctx.opened.startedAt} plan answered`,
    outputs: applied.outputs,
    ...(applied.handoff ? { handoff: applied.handoff } : {}),
  };
}
