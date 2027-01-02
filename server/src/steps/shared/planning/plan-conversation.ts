import { RunSettings } from '../../../history/accounts/run-settings';
import { join } from 'path';
import { Injectable } from '@nestjs/common';
import { RepositoryDocs } from '../subtasks/repository-docs';
import { agentFor } from '../../../config/agents/agents';
import { AppConfig } from '../../../config/env/env';
import { resumableChat } from '../../../agent/run/session';
import { StepStopped } from '../../../agent/run/step-stopped';
import { Clock } from '../../../core/clock';
import { visitStatus } from '../../../core/errors/pipeline-result';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { repoNames, checkedRepoNames } from '../../../git/repo-names';
import { RepositoryAccess } from '../git-work/repository-access';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { RunRepository } from '../../../history/runs/run.repository';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import { root } from '../../../history/files/run-paths';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { isSubtask } from '../../../contract/steps/subtask';
import type { Requirement } from '../../../contract/documents/requirement-list';
import { completePlan, type PlanResult } from '../../../agent-result/definitions/plan/plan';
import { replyHasPlan, planReplyFor, type PlanReplyResult } from '../../../agent-result/definitions/plan/reply';
import type { ResultDefinition } from '../../../agent-result/result-definition';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ArtifactValue } from '../../contract/step-contract';
import type { ModelStepContext } from '../../model-step-context';
import { planFields, readPlan, renderSummary, withPlan } from '../../plan/record';
import { buildGraph, isSplit, planItemsFromTasks, splitLimits, splitOutputs, type TaskLimits } from '../../plan/tasks';
import { improveUnits } from '../../plan-improve/coverage';
import type { OpenedStep } from '../../step-run';
import { agentFailure } from '../agent-start/agent-result';
import { AgentDoor } from '../agent-start/agent-door';
import type { LaunchResult } from '../visits/result-exchange';
import { plannerStart, type LookStart } from '../prompts/look-start';
import { requirementsBrief } from '../requirement-reads/requirements-brief';
import { StartRefused } from '../agent-start/start-refused';
import { correctCoverage } from './coverage-correction';
import { currentChange, currentPlan } from './current-plan';
import { modelVisit } from '../prompts/model-visit';
import { HOST_VISIT, ModelHostUnavailable } from '../limits/model-host-unavailable';
import { keptOf } from './kept-launch';
import { planInstructions } from './plan-instructions';
import { answerErrorsDocument } from '../questions/stored-answer-errors';
import { planErrors } from './answer-checks/plan-errors';
import type { MechanismName } from './answer-checks/mechanism-errors';
import { buildRevision } from './plan-revision';
import { withAdditions } from '../requirement-reads/requirement-additions';
import { implementedWithoutTasks } from './amendment';
import { coverageOf } from '../requirement-reads/requirement-coverage';
import {
  pageErrors,
  pageOutputs,
  pageWrite,
  replyPages,
  type CheckedPages,
  type PageMove,
} from '../screens/page-write';

/** The items of a reply that changes no plan item: a record of the reply with no change to the plan. */
const NO_ITEMS = { before: [] as string[], after: [] as string[] };

/** The session name of a chat the planner's turn opens when the run has no plan chat yet: no step shares it. */
const ONE_OFF_SESSION = 'plan-turn';

/** Orders the turns of the planner of one run, so only one runs at a time. */
interface TurnGate {
  exclusive<T>(key: string, turn: { id: string; at: string; text: string }, work: () => Promise<T>): Promise<T>;
}

/** What a reply leaves for the step that asked: the documents it writes and the handoff of a changed plan. */
interface AppliedReply {
  outputs: ArtifactValue[];
  handoff?: string;
}

/** The planner's own chat: the one way to run a planner turn outside the plan step, and the one way to apply its reply. */
@Injectable()
export class PlanConversation {
  /** Set by the server's planner turns, so a turn started here waits for the one that runs. */
  gate?: TurnGate;

  constructor(
    private readonly door: AgentDoor,
    private readonly visits: VisitRepository,
    private readonly documents: DocumentRepository,
    private readonly config: AppConfig,
    readonly clock: Clock,
    readonly chat: PlanChatStore,
    readonly docs: RepositoryDocs,
    readonly access: RepositoryAccess,
    private readonly runs: RunRepository,
    private readonly runSettings: RunSettings,
  ) {}

  private readonly replyingKeys = new Set<string>();

  /**
   * The checked pages of the run as a reply sees them: the one door to a change of them, see page-write.ts. `mounts`
   * are the run's repositories, whose screens name the pages a reply may add.
   */
  checkedPages(run: RunEntity, mounts: SandboxMount[] = []): Promise<CheckedPages> {
    return replyPages({ config: this.config, runs: this.runs, documents: this.documents }, run, mounts);
  }

  /** Marks the planner of the run as replying while `work` runs: the plan step's own visit for a person's message. */
  async whileReplying<T>(key: string, work: () => Promise<T>): Promise<T> {
    this.replyingKeys.add(key);
    try {
      return await work();
    } finally {
      this.replyingKeys.delete(key);
    }
  }

  /** True while the plan step writes a reply to a person's message. */
  isReplying(key: string): boolean {
    return this.replyingKeys.has(key);
  }

  /** What a reply may do: a run that implemented without splitting amends its plan and may not split, whatever its settings. */
  async limits(run: RunEntity): Promise<TaskLimits> {
    const base = splitLimits(run, this.config.env);
    return (await implementedWithoutTasks(this.documents, this.visits, run)) ? { ...base, maySplit: false } : base;
  }

  /** Runs `work` as a turn of the planner of the run: after the turn that runs, when the server orders them. */
  ordered<T>(key: string, turn: { id: string; at: string; text: string }, work: () => Promise<T>): Promise<T> {
    return this.gate ? this.gate.exclusive(key, turn, work) : work();
  }

  /** The plan chat of the run, or a new one when `startSession` asks for it. Null when there is none to talk in. */
  private async chatOf(
    key: string,
    runtime: string,
    startSession: boolean,
  ): Promise<{ received: string | null; fresh: boolean } | null> {
    const chat = await resumableChat(this.door.agentSteps, root(this.config), key, 'plan', runtime);
    if (chat?.chatId) return { received: chat.resultName ?? null, fresh: false };
    return startSession ? { received: null, fresh: true } : null;
  }

  /**
   * A follow-up visit of the plan step in the plan chat of the run, in plan mode with the read-only plan tools and the
   * plan step's mounts, recorded like any visit of that step. Null when the run has no plan chat yet (unless
   * `startSession` starts one, as the plan step's first visit does, with the requirements brief ahead of the prompt)
   * or the planner gave no usable answer. `prompt` gets the name of the result the chat last received. `purpose` is
   * what the log records the call for. `limits` are the run's limits when the caller already has them, so a loop of
   * visits reads them once.
   */
  async visit(
    opened: OpenedStep,
    prompt: (received: string | null) => string,
    definition: ResultDefinition,
    check: (value: unknown) => string[] = () => [],
    entries: string[] = [],
    start?: LookStart,
    startSession = false,
    purpose?: string,
    limits?: TaskLimits,
  ): Promise<{ value: unknown } | { refused: StartRefused } | null> {
    const run = opened.run;
    const env = this.config.env;
    const view = await this.runSettings.of(run);
    const { runtime, model, ...effort } = agentFor(env, view.run, 'plan-answers');
    const dir = root(this.config);
    const chat = await this.chatOf(run.key, runtime, startSession);
    if (!chat) return null;
    let text = prompt(chat.received);
    let result: LaunchResult | null = null;
    let failure: string | null = null;
    let hostWait: ModelHostUnavailable | null = null;
    let answerErrors: string[] | null = null;
    const started: { id: string | null } = { id: null };
    try {
      const names = repoNames((await this.documents.latestBody(run.key, ARTIFACTS.repos.kind)) ?? '');
      const plan = (await currentPlan(this.documents, run.key))?.items ?? [];
      const brief = requirementsBrief((await this.documents.latestBody(run.key, ARTIFACTS.requirements.kind)) ?? '');
      // A chat the visit opens is a one-off: research and plan open the plan chat themselves, with the project rules.
      if (chat.fresh) text = `${brief}\n\n${text}`;
      const mounts = await this.access.mounts(run, dir, run.key, names, run.targetPath);
      result = await this.door.outside(
        {
          step: 'plan',
          ...plannerStart(start, [...plan, brief, ...entries]),
          admitted: (id) => {
            started.id = id;
          },
        },
        {
          root: dir,
          run: view.run,
          language: view.language,
          key: run.key,
          step: 'plan',
          mode: 'plan',
          tools: 'plan',
          ...(chat.fresh ? { session: ONE_OFF_SESSION } : {}),
          runtime,
          model,
          ...effort,
          timeLimitMs: env.PLAN_TIMEOUT_MS,
          prompt: text,
          result: definition,
          check,
          call: { purpose },
          workspace: join(dir, 'worktrees', run.key),
          mounts,
          instructionsFor: await planInstructions(names, mounts, (limits ?? (await this.limits(run))).maySplit),
        },
      );
      failure = agentFailure(result, 'plan', 'plan');
    } catch (error) {
      if (error instanceof StepStopped) throw error;
      if (error instanceof StartRefused) return { refused: error };
      const kept = keptOf(error, result);
      ({ result, hostWait, answerErrors } = kept);
      failure = error instanceof SwarmloopError ? error.message : 'plan failed';
    }
    const value = failure ? undefined : result?.resultValue;
    const ok = value !== undefined;
    const ended = { result, ok, hostWait, answerErrors };
    await this.storeVisit(opened, { runtime, model, ...effort }, ended, started.id);
    if (hostWait) throw hostWait;
    return ok ? { value } : null;
  }

  /** Stores the visit with its cost, links it to its start, and keeps what an outage or an invalid answer leaves with it. */
  private async storeVisit(
    opened: OpenedStep,
    agent: { runtime: string; model: string },
    ended: {
      result: LaunchResult | null;
      ok: boolean;
      hostWait: ModelHostUnavailable | null;
      answerErrors: string[] | null;
    },
    startId: string | null,
  ): Promise<void> {
    const { result, ok, hostWait, answerErrors } = ended;
    const draft = modelVisit({
      opened,
      now: this.clock.now(),
      step: 'plan',
      mode: 'plan',
      ...agent,
      agent: result,
      callIds: result?.callIds,
      status: hostWait ? HOST_VISIT.status : visitStatus(ok ? 'ok' : 'failed'),
      exitCode: ok ? 0 : 1,
      documents: answerErrors ? [answerErrorsDocument(answerErrors)] : undefined,
    });
    const stat = await this.visits.finishVisit(
      opened.run,
      hostWait ? { ...draft, killReason: HOST_VISIT.killReason } : draft,
    );
    if (startId) await this.door.linkVisit(startId, stat.id);
  }

  /**
   * Checks the plan of a reply as a first plan, adds its requirements, records the reply with the revision it made and
   * returns what the plan step writes. A reply with no plan and no requirements keeps the stored plan. `mechanisms` is the
   * list of the stored research result, the caller holds it already.
   */
  async applyReply(
    ctx: ModelStepContext,
    reply: PlanReplyResult,
    reason: string,
    mechanisms: MechanismName[],
    pages: CheckedPages,
  ): Promise<AppliedReply> {
    const list = await ctx.reread(ARTIFACTS.requirementList);
    const grown = withAdditions(list ?? [], reply.requirements ?? []);
    const grew = grown.length > (list?.length ?? 0);
    if (!replyHasPlan(reply) && !grew) {
      const moved = pageWrite(pages, reply);
      await this.record(ctx, reply, reason, NO_ITEMS, moved.changes);
      return { outputs: pageOutputs(moved) };
    }
    const coverage = grown.length > 0 ? await this.checkedCoverage(ctx, reply, grown, mechanisms, pages) : null;
    const final = coverage?.value ?? reply;
    const kept = [
      ...(grew ? [{ artifact: ARTIFACTS.requirementList, value: grown }] : []),
      ...(coverage
        ? [{ artifact: ARTIFACTS.requirementCoverage, value: coverageOf(coverage.list, coverage.units) }]
        : []),
    ];
    const moved = pageWrite(pages, final);
    if (!replyHasPlan(final)) {
      await this.record(ctx, reply, reason, NO_ITEMS, moved.changes);
      return { outputs: [...kept, ...pageOutputs(moved)] };
    }
    const planned = completePlan(final);
    // A reply that gives no change keeps the one the run was planned with: its names come from it.
    const change = planned.change ?? (await currentChange(this.documents, ctx.opened.run.key));
    const withChange = change ? { ...planned, change } : planned;
    const changed = await this.changedPlan(ctx, withChange, reply, reason, moved.changes);
    return { outputs: [...changed.outputs, ...kept, ...pageOutputs(moved)], handoff: changed.handoff };
  }

  /**
   * Records the reply of a person's message as an entry of the chat, and the revision of its page changes, and changes no
   * plan item. Gives the checked pages the reply leaves, for the step to write.
   */
  async recordReply(
    ctx: ModelStepContext,
    reply: PlanReplyResult,
    reason: string,
    pages: CheckedPages,
  ): Promise<AppliedReply['outputs']> {
    const moved = pageWrite(pages, reply);
    await this.record(ctx, reply, reason, NO_ITEMS, moved.changes);
    return pageOutputs(moved);
  }

  /** Records the revision of a reply that holds a plan, and gives the plan outputs of the plan step. */
  private async changedPlan(
    ctx: ModelStepContext,
    result: PlanResult,
    reply: PlanReplyResult,
    reason: string,
    changes: PageMove['changes'],
  ): Promise<Required<AppliedReply>> {
    const run = ctx.opened.run;
    const docs = await this.docs.ofRun(run.key);
    const graph = isSplit(result) ? buildGraph(result, docs) : null;
    const body = (await ctx.reread(ARTIFACTS.requirements)) ?? '';
    const before = readPlan(body);
    const fields = graph
      ? planFields(planItemsFromTasks(graph.tasks), before?.name, before?.overview)
      : planFields(result.plan, before?.name, before?.overview);
    const prior = (await currentPlan(this.documents, run.key))?.items ?? [];
    await this.record(ctx, reply, reason, { before: prior, after: fields.items }, changes);
    return {
      outputs: [
        { artifact: ARTIFACTS.requirements, value: withPlan(body, fields) },
        { artifact: ARTIFACTS.planResult, value: result },
        ...((await this.limits(run)).maySplit ? splitOutputs(graph) : []),
      ],
      handoff: renderSummary(result.summary, fields.items),
    };
  }

  /** The reply checked against the requirement list as it grew: a gap goes back once, in the same chat, with the same check. */
  private async checkedCoverage(
    ctx: ModelStepContext,
    reply: PlanReplyResult,
    grown: Requirement[],
    mechanisms: MechanismName[],
    pages: CheckedPages,
  ) {
    const run = ctx.opened.run;
    const limits = await this.limits(run);
    const subtask = isSubtask(run);
    const coverage = (await ctx.reread(ARTIFACTS.requirementCoverage)) ?? [];
    const names = checkedRepoNames((await ctx.reread(ARTIFACTS.repos)) ?? []);
    const mounts = await this.access.mounts(run, root(this.config), run.key, names, run.targetPath);
    const readOnly = await this.access.readOnlyAmong(run, names);
    return correctCoverage(
      ctx,
      {
        mounts,
        instructionsFor: await planInstructions(names, mounts, limits.maySplit),
        result: planReplyFor({ split: limits.maySplit, subtask, pageChanges: pages.offered }),
        check: (value) => [
          ...planErrors(completePlan(value as Partial<PlanResult>), limits, subtask, mechanisms, names, readOnly),
          ...pageErrors(pages, value as PlanReplyResult),
        ],
        read: (value) => ({
          ...(value as PlanReplyResult),
          requirements: reply.requirements,
          pageChanges: (value as PlanReplyResult).pageChanges ?? reply.pageChanges,
        }),
        listOf: () => grown,
        unitsOf: (value) => improveUnits(completePlan(value), coverage),
      },
      reply,
    );
  }

  /**
   * The reply entry, and the revision when the plan items or the checked pages changed. A reply of an event that was
   * recorded is not written again.
   */
  private async record(
    ctx: ModelStepContext,
    reply: PlanReplyResult,
    reason: string,
    items: { before: string[]; after: string[] },
    pages: PageMove['changes'],
  ): Promise<void> {
    const key = ctx.opened.run.key;
    const entryKey = `reply-${ctx.opened.startedAt}`;
    const log = await this.chat.read(key);
    if (log.entries.some((entry) => entry.key === entryKey)) return;
    const at = this.clock.iso();
    const changed = JSON.stringify(items.before) !== JSON.stringify(items.after) || pages.length > 0;
    const revision = changed ? buildRevision({ ...items, pages, reason, known: log.revisions, at }) : null;
    if (revision) await this.chat.appendRevision(key, revision);
    await this.chat.appendEntry(key, {
      key: entryKey,
      role: 'planner',
      text: reply.reply,
      at,
      state: 'taken',
      ...(revision ? { version: revision.version } : {}),
    });
  }
}
