import { resumableChat } from '../../../agent/run/session';
import { isSubtask } from '../../../contract/steps/subtask';
import type { RunEntity } from '../../../history/entities';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { PlanChatEntry, PlanChatLog } from '../../../contract/backlog/plan-chat';
import { pendingMessages, type PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { AgentStepRepository } from '../../../history/visits/agent-step.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import type { RuntimeName } from '../../../integrations/agent-runtime/runtime-name';
import { checkedRepoNames } from '../../../git/repo-names';
import type { RepositoryAccess } from '../../shared/git-work/repository-access';
import { completePlan, type PlanResult } from '../../../agent-result/definitions/plan/plan';
import { planReplyFor, type PlanReplyResult } from '../../../agent-result/definitions/plan/reply';
import { resultPromptFor } from '../../../agent-result/result-prompt';
import type { ArtifactValue, StepResult } from '../../contract/step-contract';
import type { ModelStepContext } from '../../model-step-context';
import { ARTIFACTS } from '../../contract/artifacts';
import { withAddedRepos } from '../../follow-up';
import { implementedWithoutTasks } from '../../shared/planning/amendment';
import { skillMessage } from '../../shared/prompts/skill-prompt';
import { planErrors } from '../../shared/planning/answer-checks/plan-errors';
import type { MechanismName } from '../../shared/planning/answer-checks/mechanism-errors';
import type { PlanConversation } from '../../shared/planning/plan-conversation';
import { replyEscalation } from '../../shared/planning/reply-escalation';
import { pageErrors, type CheckedPages } from '../../shared/screens/page-write';
import { planInstructions } from '../../shared/planning/plan-instructions';
import { storedImpact, storedMechanisms } from '../../shared/requirement-reads/research-reads';
import { storedGraph } from '../../shared/subtasks/stored-graph';
import { appendImpact, appendMechanisms } from '../../shared/visits/handoff';
import { readExchangeFacts, type ExchangeFacts } from '../../shared/starters/exchange-facts';
import type { StarterExchange } from '../../shared/starters/starter-exchange';
import { startedTasks, type TaskLimits } from '../tasks';
import { planChatAmends, planChatFollowUp } from '../plan.prompts';
import type { EpicRead } from '../../implement/asking/epic-plan';
import type { DocsLists } from '../../shared/subtasks/file-overlap';
import type { PartLine } from '../../shared/subtasks/subtask-status';
import { messageCheck, messageOutputs, onceReads, readMessageState } from './changes';
import { readPlan } from '../record';
import { handUpReply, tellParent } from './subtask-reply';

/** What the plan step answers a person's messages with. */
export interface MessageDeps {
  planChat: PlanChatStore;
  conversation: PlanConversation;
  documents: DocumentRepository;
  visits: VisitRepository;
  /** The one reader of the run's repository access, which marks a read-only repository as a scratch copy. */
  access: RepositoryAccess;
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
  /** The subtask lines of an epic, read once for a check that needs the ended ids. */
  parts: (run: RunEntity) => Promise<PartLine[]>;
}

/**
 * What a message is asked and checked with: the part actions for a split run whose tasks started, an amendment for a run
 * that implemented. A subtask implemented once its own implement visit exists; its reply is checked against the facts of its epic.
 */
async function replyRoute(
  deps: MessageDeps,
  ctx: ModelStepContext,
  reads: Pick<ModelStepContext, 'reread'>,
  limits: TaskLimits,
  subtask: boolean,
  facts: ExchangeFacts,
  docs: DocsLists,
  mechanisms: MechanismName[],
  source: string,
  pages: CheckedPages,
) {
  const { run } = ctx.opened;
  const repos = [...docs.keys()];
  const readOnly = await deps.access.readOnlyAmong(run, repos);
  const graph = await storedGraph(reads);
  const adding = limits.maySplit && !subtask && startedTasks(graph.tasks).length > 0;
  const implemented =
    (await implementedWithoutTasks(deps.documents, deps.visits, run)) ||
    (subtask && (await deps.visits.hasAgentVisit(run.id, 'implement')));
  const followUp =
    implemented && !adding
      ? (messages: readonly { text: string }[], text: string) => planChatAmends(messages, text, subtask)
      : (messages: readonly { text: string }[], text: string) => planChatFollowUp(messages, text, subtask);
  const read = adding
    ? await readMessageState(
        reads,
        run.key,
        graph,
        docs,
        await deps.parts(run),
        deps.conversation.clock.iso(),
        readOnly,
      )
    : null;
  const checkPages = (value: unknown) => pageErrors(pages, value as PlanReplyResult);
  return {
    asked: planReplyFor({
      split: limits.maySplit,
      subtask,
      ...(adding ? { partActions: true as const } : {}),
      pageChanges: pages.offered,
    }),
    followUp,
    implemented,
    read,
    check: read
      ? (value: unknown) => [...messageCheck(read, deps.conversation.clock.iso(), source)(value), ...checkPages(value)]
      : (value: unknown) => {
          const given = completePlan(value as Partial<PlanResult>);
          return [
            ...planErrors(given, limits, subtask, mechanisms, repos, readOnly),
            ...deps.exchange.check(run, given, facts, 'plan'),
            ...checkPages(value),
          ];
        },
  };
}

/**
 * Records the reply. A reply to a split run whose tasks started keeps its actions as a pending change of the plan
 * step's visit, for the pass that follows to take, and its page changes are written with the reply; any other reply is
 * applied as a plan.
 */
async function applyMessageReply(
  deps: MessageDeps,
  ctx: ModelStepContext,
  reply: PlanReplyResult,
  reason: string,
  route: { read: EpicRead | null; mechanisms: MechanismName[]; source: string; key: string; pages: CheckedPages },
) {
  const { conversation } = deps;
  if (!route.read) return conversation.applyReply(ctx, reply, reason, route.mechanisms, route.pages);
  const pageOutputs = await conversation.recordReply(ctx, reply, reason, route.pages);
  const event = { key: route.key, source: route.source, at: conversation.clock.iso() };
  return { outputs: [...messageOutputs(route.read, reply, event), ...pageOutputs] };
}

/** The stored research result's Impact and Mechanisms sections, and the mechanism list the plan check refuses names outside of. */
async function researchSections(reads: Pick<ModelStepContext, 'reread'>) {
  const research = await reads.reread(ARTIFACTS.researchResult);
  return {
    mechanisms: research?.mechanisms ?? [],
    impact: storedImpact(research, await reads.reread(ARTIFACTS.impact)),
    mechanismsText: storedMechanisms(research, await reads.reread(ARTIFACTS.mechanisms)),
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

/** Tells the parent run what its subtask's planner answered, and gives back the wait the reply leaves, when it leaves one. */
async function handUp(
  deps: MessageDeps,
  ctx: ModelStepContext,
  said: {
    parent: RunEntity;
    pending: readonly PlanChatEntry[];
    reply: PlanReplyResult;
    applied: { outputs: ArtifactValue[]; handoff?: string };
    implemented: boolean;
  },
): Promise<StepResult | null> {
  const { parent, pending, reply, applied, implemented } = said;
  const author = pending.find((message) => message.author)?.author ?? null;
  const message = pending.map((entry) => entry.text.trim()).join('\n\n');
  await tellParent(deps, ctx, parent, { author, message, reply: reply.reply });
  const wait = await handUpReply(deps, ctx, reply, implemented, applied.outputs);
  return wait ? { ...wait, ...(applied.handoff ? { handoff: applied.handoff } : {}) } : null;
}

/**
 * The messages a person sent are answered in the plan's own chat, with the reply the planner gives. Null when none is
 * waiting, or when there is no plan or no plan chat yet: the message then waits for the first plan, and plan-improve sends the run back.
 */
export async function answerMessages(
  deps: MessageDeps | null,
  ctx: ModelStepContext,
  readChat: () => Promise<PlanChatLog>,
): Promise<StepResult | null> {
  const { run } = ctx.opened;
  if (!deps) return null;
  const { conversation } = deps;
  const pending = pendingMessages(await readChat());
  const chat =
    pending.length > 0
      ? await resumableChat(deps.agentSteps, deps.root, run.key, 'plan', deps.runtimeOf(ctx.current))
      : null;
  // The chat can exist before the first plan (research shares it): a message waits until there is a plan to change.
  if (!chat?.chatId) return null;
  const requirements = (await ctx.reread(ARTIFACTS.requirements)) ?? '';
  if (!readPlan(requirements)) return null;
  const names = checkedRepoNames((await ctx.reread(ARTIFACTS.repos)) ?? []);
  const mounts = await deps.access.mounts(run, deps.root, run.key, names, run.targetPath);
  const pages = await conversation.checkedPages(run, mounts);
  const limits = await conversation.limits(run);
  const subtask = isSubtask(run);
  const parent = subtask ? await deps.parentOf(run) : null;
  const reads = onceReads(ctx);
  const sections = await researchSections(reads);
  const who = pending.find((message) => message.author)?.author ?? 'you';
  const source = `The planner answered ${who}`;
  const route = await replyRoute(
    deps,
    ctx,
    reads,
    limits,
    subtask,
    parent?.facts ?? (await readExchangeFacts(deps.documents, run, null)),
    await conversation.docs.ofRun(run.key),
    sections.mechanisms,
    source,
    pages,
  );
  const { asked, followUp, check, implemented, read } = route;
  const received = chat.resultName ?? null;
  const reason = pending.map((message) => message.text.trim()).join('\n\n');
  // The reply streams to the person while the planner writes it, until its stored entry takes its place.
  const answered = await conversation.whileReplying(run.key, async () => {
    const added = await ctx.reread(ARTIFACTS.addedRepos);
    const launched = await ctx.launch({
      prompt: withAddedRepos(
        appendMechanisms(
          appendImpact(followUp(pending, resultPromptFor(asked, received)), sections.impact),
          sections.mechanismsText,
        ),
        added,
      ),
      // The whole brief for a chat that is new to its runtime, and for the correction that may follow the reply.
      briefFor: () =>
        withAddedRepos(
          appendMechanisms(
            appendImpact(
              [
                skillMessage('plan', requirements, names, [], mounts, { split: limits.maySplit }),
                followUp(pending, resultPromptFor(asked, null)),
              ].join('\n\n'),
              sections.impact,
            ),
            sections.mechanismsText,
          ),
          added,
        ),
      mounts,
      instructionsFor: await planInstructions(names, mounts, limits.maySplit),
      result: asked,
      check,
      call: { purpose: 'answer-person' },
    });
    const reply = launched.resultValue as PlanReplyResult;
    return {
      reply,
      applied: await applyMessageReply(deps, ctx, reply, reason, {
        read,
        mechanisms: sections.mechanisms,
        source,
        key: pending[0].key,
        pages,
      }),
    };
  });
  const { reply, applied } = answered;
  await takeMessages(deps, run.key, pending, reply, parent !== null);
  if (parent) {
    const wait = await handUp(deps, ctx, { parent: parent.run, pending, reply, applied, implemented });
    if (wait) return wait;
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
