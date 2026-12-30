import { agentFor } from '../../config/agents/agents';
import type { RunEntity, StepStatEntity } from '../../history/entities';
import { AttachmentStore } from '../../history/files/attachment-store';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AgentProfile, InputSpec, StepCapabilities, StepInput, StepResult } from '../contract/step-contract';
import { StepKernel } from '../step-kernel';
import { SwarmloopEnv } from '../../config/env/env';
import { root } from '../../history/files/run-paths';
import { resumableChat } from '../../agent/run/session';
import { isSubtask } from '../../contract/steps/subtask';
import { StepName } from '../../contract/steps/steps';
import { SandboxService } from '../../sandbox/sandbox.service';
import { AgentStep, instructionsInput, lateInput, ModelStepContext, REQUIREMENTS_INPUT } from '../agent-step';
import { AgentDoor } from '../shared/agent-start/agent-door';
import { assumptions, withHandoff, withImpact, withMechanisms } from '../shared/visits/handoff';
import { unanswered } from '../shared/questions/answers';
import { storedImpact, storedMechanisms } from '../shared/requirement-reads/research-reads';
import { checkedRepoNames } from '../../git/repo-names';
import { planFields, readPlan, renderSummary, withPlan } from './record';
import { renderQuestions } from '../research/record';
import { buildGraph, isSplit, planItemsFromTasks, splitLimits, splitOutputs } from './tasks';
import { withNamedFileLines } from './named-file-lines';
import { planFor, type PlanResult } from '../../agent-result/definitions/plan/plan';
import { ARTIFACTS } from '../contract/artifacts';
import { correctCoverage, gapLines } from '../shared/planning/coverage-correction';
import { coverageOf } from '../shared/requirement-reads/requirement-coverage';
import { checkedCoverage } from './coverage';
import { waitingForAnswers } from './waiting';
import { readExchangeFacts } from '../shared/starters/exchange-facts';
import { StarterExchange } from '../shared/starters/starter-exchange';
import { RepositoryDocs } from '../shared/subtasks/repository-docs';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import { PlanConversation } from '../shared/planning/plan-conversation';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { splitFacts } from './task-depth';
import { answerMessages, type MessageDeps } from './messages/answer';
import { SCREEN_CAPTURE, type ScreenCapture } from '../shared/screens/screen-capture';
import { SubtaskOps } from '../shared/subtasks/subtask-ops';
import { planInstructions } from '../shared/planning/plan-instructions';
import { withLookPages } from '../shared/screens/approved-looks';
import { pageNamesIn, readScreensOf } from '../shared/screens/page-names';
import { pageOutputs, pageWrite, pagesAfter, recordPageChanges, visitPages } from '../shared/screens/page-write';
import type { LooksDeps } from './drawings/approved-image';
import type { PlanReads, PlanVisit } from './visit-state';
import { launchPlan, withDrawings, type PlanLaunchDeps } from './visit-launch';
import { drawingOf, pictureApproval } from './drawings/visit-pictures';
import { approvedDrawings } from './drawings/approved-drawings';

const INPUTS = {
  requirements: REQUIREMENTS_INPUT,
  questions: lateInput(ARTIFACTS.questions),
  answers: lateInput(ARTIFACTS.answers),
  answeredQuestions: lateInput(ARTIFACTS.answeredQuestions),
  impact: lateInput(ARTIFACTS.impact),
  mechanisms: lateInput(ARTIFACTS.mechanisms),
  researchResult: lateInput(ARTIFACTS.researchResult),
  planResult: lateInput(ARTIFACTS.planResult),
  requirementList: lateInput(ARTIFACTS.requirementList),
  checkPages: lateInput(ARTIFACTS.checkPages),
  repos: { ...lateInput(ARTIFACTS.repos), need: 'start' },
  addedRepos: lateInput(ARTIFACTS.addedRepos),
  instructions: instructionsInput('plan'),
} as const satisfies InputSpec;

@Injectable()
export class PlanStep extends AgentStep<typeof INPUTS> {
  readonly inputs = INPUTS;
  readonly name: StepName = 'plan';
  override readonly capabilities: StepCapabilities = { revisesRequirements: true };

  readonly outputs = [
    ARTIFACTS.requirements,
    ARTIFACTS.questions,
    ARTIFACTS.subtasks,
    ARTIFACTS.keep,
    ARTIFACTS.contract,
    ARTIFACTS.needs,
    ARTIFACTS.planResult,
    ARTIFACTS.checkPages,
    ARTIFACTS.requirementCoverage,
    ARTIFACTS.requirementList,
    ARTIFACTS.plannerChanges,
  ];

  constructor(
    kernel: StepKernel,
    sandbox: SandboxService,
    door: AgentDoor,
    @Inject(SCREEN_CAPTURE) private readonly capture: ScreenCapture,
    private readonly repositoryDocs: RepositoryDocs,
    private readonly access: RepositoryAccess,
    @Optional() private readonly planChat?: PlanChatStore,
    @Optional() private readonly conversation?: PlanConversation,
    @Optional() private readonly subtasks?: SubtaskOps,
    @Optional() private readonly files?: AttachmentStore,
  ) {
    super(kernel, sandbox, door);
  }

  protected profile(env: SwarmloopEnv, run?: RunEntity | null): AgentProfile {
    return {
      ...agentFor(env, run ?? null, 'plan'),
      mode: 'plan',
      tools: 'plan',
      timeLimitMs: env.PLAN_TIMEOUT_MS,
      session: 'resume',
    };
  }

  protected async produce(input: StepInput<typeof INPUTS>, ctx: ModelStepContext): Promise<StepResult> {
    const reads = await this.readsOf(ctx);
    const early = await this.earlyResult(input, ctx, reads);
    if (early) return early;
    const visit = await this.visitOf(input, ctx, reads);
    const launch = await launchPlan(this.launchDeps(), input.requirements, ctx, reads, visit);
    const outcome = await this.subtaskExchange(ctx, reads, visit, launch.exchange, launch.result);
    if (outcome?.wait) {
      return outcome.wait;
    }
    const waiting = waitingForAnswers(ctx, visit, launch.result);
    if (waiting) {
      return waiting;
    }
    const approval = await pictureApproval({ subtasks: this.subtasks, config: this.config }, ctx, visit, launch, reads);
    if (approval) {
      return approval;
    }
    const coverage = visit.list ? await checkedCoverage(ctx, visit, launch, visit.list) : null;
    return this.done(input, ctx, visit, coverage, launch.result, outcome?.assumed ?? []);
  }

  private async readsOf(ctx: ModelStepContext): Promise<PlanReads> {
    const questions = (await ctx.reread(ARTIFACTS.questions)) ?? '';
    const answers = (await ctx.reread(ARTIFACTS.answers)) ?? '';
    const researched = await ctx.reread(ARTIFACTS.researchResult);
    const planned = await ctx.reread(ARTIFACTS.planResult);
    return { questions, answers, researched, planned };
  }

  /** The result of a visit that needs no agent: open questions, a message of a person, or a plan already stored. */
  private async earlyResult(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    reads: PlanReads,
  ): Promise<StepResult | null> {
    if (unanswered(reads.questions, [reads.researched, reads.planned], reads.answers).length > 0) {
      return {
        route: { to: 'wait', reason: 'questions are open' },
        summary: `${ctx.opened.startedAt} questions are open`,
        outputs: [],
      };
    }
    const answered = await answerMessages(this.messageDeps(), ctx);
    if (answered) return answered;
    const { requirements } = input;
    const stored = readPlan(requirements);
    if (stored && stored.decision !== 'revise') {
      return {
        route: { to: 'next' },
        summary: `${ctx.opened.startedAt} plan done`,
        outputs: [{ artifact: ARTIFACTS.requirements, value: requirements }],
        handoff: stored.items.map((item) => `- ${item}`).join('\n'),
      };
    }
    return null;
  }

  private async visitOf(input: StepInput<typeof INPUTS>, ctx: ModelStepContext, reads: PlanReads): Promise<PlanVisit> {
    const names = checkedRepoNames((await ctx.reread(ARTIFACTS.repos)) ?? []);
    const mounts = await this.access.mounts(
      ctx.opened.run,
      root(this.config),
      ctx.opened.run.key,
      names,
      ctx.opened.run.targetPath,
    );
    const readOnly = await this.access.readOnlyAmong(ctx.opened.run, names);
    const prior = await ctx.reread(ARTIFACTS.handoff);
    const impact = storedImpact(reads.researched, await ctx.reread(ARTIFACTS.impact));
    const mechanismsText = storedMechanisms(reads.researched, await ctx.reread(ARTIFACTS.mechanisms));
    const { answers } = reads;
    const sections = withNamedFileLines(
      withMechanisms(
        withImpact(withHandoff(answers.trim() ? [{ heading: 'Answers', body: answers }] : [], prior), impact),
        mechanismsText,
      ),
      [input.requirements, answers, prior, impact, mechanismsText].join('\n'),
      mounts,
    );
    const session = await this.sessionFor(ctx.opened.run);
    const limits = splitLimits(ctx.opened.run, this.config.env);
    const added = await ctx.reread(ARTIFACTS.addedRepos);
    const list = await ctx.reread(ARTIFACTS.requirementList);
    const subtask = isSubtask(ctx.opened.run);
    // The screens of the first mount are read once: the environment and its version belong to the drawings and the pages.
    const screens = await readScreensOf(mounts);
    const environment = screens[0]?.environment;
    const version = screens[0]?.version;
    const pages = await visitPages(this.looksDeps(), ctx, pageNamesIn(screens));
    const looks = pages.looks;
    const checkPages = withLookPages(pages.stored, looks);
    const round = this.roundOf(ctx.opened.stats);
    const drawing = await drawingOf({ capture: this.capture, config: this.config }, ctx, {
      environment,
      version,
      mounts,
      round,
      checkPages,
      looks,
      named: reads.researched?.checkAnswers,
    });
    const asked = planFor({
      split: limits.maySplit,
      subtask,
      screens: Boolean(environment),
      pageChanges: pages.offered,
    });
    return {
      names,
      readOnly,
      mounts,
      impact,
      mechanisms: reads.researched?.mechanisms ?? [],
      mechanismsText,
      sections,
      session,
      limits,
      added,
      list,
      subtask,
      asked,
      environment,
      version,
      pages,
      looks,
      checkPages,
      drawing,
      instructionsFor: await planInstructions(names, mounts, limits.maySplit, { screens: Boolean(environment) }),
      round,
    };
  }

  /** A subtask hands back what it asks, decides and leaves out through the one exchange; a run that is not a subtask asks a person. */
  private async subtaskExchange(
    ctx: ModelStepContext,
    reads: PlanReads,
    visit: PlanVisit,
    exchange: StarterExchange,
    result: PlanResult,
  ): Promise<Awaited<ReturnType<StarterExchange['act']>> | null> {
    if (!visit.subtask) return null;
    const outcome = await exchange.act(ctx, result, {
      step: this.name,
      route: 'document',
      mayAsk: true,
      outputs: [{ artifact: ARTIFACTS.planResult, value: result }],
    });
    if (outcome.wait) return outcome;
    await ctx.write(ARTIFACTS.needs, '');
    // The questions the parent answered are closed once the plan goes on.
    if (reads.questions.trim()) await ctx.write(ARTIFACTS.questions, '');
    return outcome;
  }

  private launchDeps(): PlanLaunchDeps {
    return {
      env: this.config.env,
      clock: this.clock,
      step: this.name,
      capture: this.capture,
      config: this.config,
      exchangeFacts: (run) => this.exchangeFacts(run),
      looks: this.looksDeps(),
    };
  }

  private async done(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    visit: PlanVisit,
    coverage: Awaited<ReturnType<typeof correctCoverage<PlanResult>>> | null,
    first: PlanResult,
    assumedQuestions: Parameters<typeof renderQuestions>[0],
  ): Promise<StepResult> {
    const { limits } = visit;
    const result = await this.withDrawnLooks(
      ctx.opened.run,
      withDrawings(coverage?.value ?? first, first.drawings),
      visit,
    );
    const gaps = gapLines(coverage?.problems ?? []);
    const graph = isSplit(result) ? buildGraph(result, await this.repositoryDocs.of(visit.names)) : null;
    const fields = graph
      ? planFields(planItemsFromTasks(graph.tasks))
      : planFields(result.plan, result.name, result.overview);
    const named = await visit.pages.ownLooks(result.approvedLooks ?? []);
    const written = pageWrite(visit.pages, result, named);
    await recordPageChanges(this.planChat, ctx.opened.run.key, fields.items, written.changes, this.clock.iso());
    const summary = renderSummary(result.summary, fields.items);
    const assumed = assumedQuestions?.length ? assumptions(renderQuestions(assumedQuestions)) : '';
    const notes = [...gaps, ...(assumed ? [assumed] : [])];
    return {
      route: { to: 'next' },
      summary: [`${ctx.opened.startedAt} plan done`, ...fields.items, ...gaps].join('\n'),
      outputs: [
        { artifact: ARTIFACTS.requirements, value: withPlan(input.requirements, fields) },
        { artifact: ARTIFACTS.planResult, value: result },
        ...pageOutputs(written),
        ...(limits.maySplit ? splitOutputs(graph) : []),
        ...(coverage
          ? [{ artifact: ARTIFACTS.requirementCoverage, value: coverageOf(coverage.list, coverage.units) }]
          : []),
      ],
      handoff: notes.length > 0 ? [summary.trimEnd(), ...notes].join('\n') : summary,
      ...(limits.maySplit && graph ? { facts: splitFacts(graph.tasks) } : {}),
    };
  }

  private looksDeps(): LooksDeps {
    return { config: this.config, runs: this.runs, documents: this.documents };
  }

  /**
   * The result with the approved looks of its drawn pictures added after the person's: their renders are copied into the
   * run's attachments here, before the looks are resolved. A drawing makes a look only for a page the checked list keeps
   * after the result's changes, so a take-off lasts. Without an attachment store the result stays as it is.
   */
  private async withDrawnLooks(run: RunEntity, result: PlanResult, visit: PlanVisit): Promise<PlanResult> {
    if (!this.files) return result;
    const deps = { ...this.looksDeps(), files: this.files };
    const allowed = pagesAfter(visit.pages, result);
    const drawn = await approvedDrawings(deps, run, result.approvedLooks, result.drawings, allowed);
    return drawn.length > 0 ? { ...result, approvedLooks: [...(result.approvedLooks ?? []), ...drawn] } : result;
  }

  /** What the messages of a person are answered with; null when the step has no plan chat or conversation. */
  private messageDeps(): MessageDeps | null {
    const { planChat, conversation } = this;
    if (!planChat || !conversation) return null;
    return {
      planChat,
      conversation,
      parts: (run) => this.runs.childLines(run),
      documents: this.documents,
      visits: this.visits,
      access: this.access,
      agentSteps: this.door.agentSteps,
      root: root(this.config),
      runtimeOf: (run) => this.profile(this.config.env, run).runtime,
      exchange: new StarterExchange(planChat, this.clock),
      parentOf: async (run) => {
        const parent = await this.parentRun(run);
        return parent ? { run: parent, facts: await readExchangeFacts(this.documents, run, parent) } : null;
      },
    };
  }

  /** The number of this plan visit as text: the pictures of one visit share it. */
  private roundOf(stats: StepStatEntity[]): string {
    return String(stats.filter((stat) => stat.step === this.name).length + 1);
  }

  /** A stored visit of the plan step itself makes this a re-plan (a planner's turn in the chat is no plan visit); the session records the last definition sent into the shared chat. */
  private async sessionFor(run: RunEntity) {
    const { runtime } = this.profile(this.config.env, run);
    const chat = await resumableChat(this.door.agentSteps, root(this.config), run.key, 'plan', runtime);
    const planVisit = await this.visits.hasStepVisit(run.id, 'plan');
    const continued = planVisit ? chat : null;
    const received = chat?.chatId ? (chat.resultName ?? null) : null;
    return { runtime, chat, received, goesOn: Boolean(continued?.chatId) };
  }
}
