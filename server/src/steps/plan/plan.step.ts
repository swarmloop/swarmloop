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
import { withHandoff, withImpact, withMechanisms } from '../shared/visits/handoff';
import { unanswered } from '../shared/questions/answers';
import { storedImpact, storedMechanisms } from '../shared/requirement-reads/research-reads';
import { checkedRepoNames } from '../../git/repo-names';
import { readPlan } from './record';
import { splitLimits } from './tasks';
import { withNamedFileLines } from './named-file-lines';
import { planFor, type PlanResult } from '../../agent-result/definitions/plan/plan';
import { ARTIFACTS } from '../contract/artifacts';
import { checkedCoverage } from './coverage';
import { waitingForAnswers } from './waiting';
import { readExchangeFacts } from '../shared/starters/exchange-facts';
import { StarterExchange } from '../shared/starters/starter-exchange';
import { RepositoryDocs } from '../shared/subtasks/repository-docs';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import { PlanConversation } from '../shared/planning/plan-conversation';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { answerMessages, type MessageDeps } from './messages/answer';
import { SCREEN_CAPTURE, type ScreenCapture } from '../shared/screens/screen-capture';
import { SubtaskOps } from '../shared/subtasks/subtask-ops';
import { planInstructions } from '../shared/planning/plan-instructions';
import { withLookPages } from '../shared/screens/approved-looks';
import { pageNamesIn, readScreensOf } from '../shared/screens/page-names';
import { visitPages } from '../shared/screens/page-write';
import type { LooksDeps } from './drawings/approved-image';
import { readOnce } from '../../core/runtime/concurrency/read-once';
import type { PlanReads, PlanVisit } from './visit-state';
import { launchPlan, withDrawings, type PlanLaunchDeps } from './visit-launch';
import { approverOf, drawingOf, pictureApproval } from './drawings/visit-pictures';
import { latestDrawings } from './drawings/draw';
import { planDone, type PlanDoneDeps } from './done-result';
import { readDrawingRecord } from './drawings/approved-drawings';
import type { PlanChatLog } from '../../contract/backlog/plan-chat';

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
    const deps = { subtasks: this.subtasks, config: this.config };
    const approval = await pictureApproval(deps, ctx, visit, launch, reads);
    if (approval) {
      return approval;
    }
    const coverage = visit.list ? await checkedCoverage(ctx, visit, launch, visit.list) : null;
    const corrected = coverage && coverage.value !== launch.result ? coverage.value : null;
    if (corrected) {
      // A correction may draw or ask again: its result goes through the same ask before the plan is done.
      // The drawings of the first pass and those the correction drew are kept once, the latest of each page and state.
      const drawings = latestDrawings([...(launch.result.drawings ?? []), ...launch.drawn().map((one) => one.drawing)]);
      const again = { ...launch, result: withDrawings(corrected, drawings) };
      const asked = await pictureApproval(deps, ctx, visit, again, reads);
      if (asked) return asked;
      return planDone(this.doneDeps(), input, ctx, visit, coverage, again.result, outcome?.assumed ?? []);
    }
    return planDone(this.doneDeps(), input, ctx, visit, coverage, launch.result, outcome?.assumed ?? []);
  }

  private async readsOf(ctx: ModelStepContext): Promise<PlanReads> {
    const questions = (await ctx.reread(ARTIFACTS.questions)) ?? '';
    const answers = (await ctx.reread(ARTIFACTS.answers)) ?? '';
    const researched = await ctx.reread(ARTIFACTS.researchResult);
    const planned = await ctx.reread(ARTIFACTS.planResult);
    return { questions, answers, researched, planned, chat: readOnce(() => this.planChatLog(ctx.opened.run.key)) };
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
    const answered = await answerMessages(this.messageDeps(), ctx, reads.chat);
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
      approves: approverOf(environment) !== null,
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
      drawingRecord: readOnce(() => readDrawingRecord(this.looksDeps(), ctx.opened.run, looks)),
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

  private async planChatLog(key: string): Promise<PlanChatLog> {
    return this.planChat ? this.planChat.read(key) : { entries: [], revisions: [] };
  }

  private doneDeps(): PlanDoneDeps {
    return {
      looks: this.looksDeps(),
      files: this.files,
      repositoryDocs: this.repositoryDocs,
      planChat: this.planChat,
      clock: this.clock,
    };
  }

  private looksDeps(): LooksDeps {
    return { config: this.config, runs: this.runs, documents: this.documents };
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
