import { agentFor } from '../../config/agents/agents';
import type { RunEntity } from '../../history/entities';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AgentProfile, InputSpec, StepCapabilities, StepInput, StepResult } from '../contract/step-contract';
import { StepKernel } from '../step-kernel';
import { SwarmloopEnv } from '../../config/env/env';
import { root } from '../../history/files/run-paths';
import { resumableChat } from '../../agent/run/session';
import { CONTRACT_KIND, isSubtask } from '../../contract/steps/subtask';
import { StepName } from '../../contract/steps/steps';
import { SandboxService } from '../../sandbox/sandbox.service';
import { AgentStep, instructionsInput, lateInput, ModelStepContext, REQUIREMENTS_INPUT } from '../agent-step';
import { AgentDoor } from '../shared/agent-start/agent-door';
import { assumptions, withHandoff, withImpact } from '../shared/visits/handoff';
import { unanswered } from '../shared/questions/answers';
import { storedImpact } from '../shared/requirement-reads/research-reads';
import { checkedRepoNames, mountsForStep } from '../../git/repo-names';
import { planFields, readPlan, renderSummary, withPlan } from './record';
import { renderQuestions } from '../research/record';
import { buildGraph, isSplit, planItemsFromTasks, splitLimits, splitOutputs } from './tasks';
import { withNamedFileLines } from './named-file-lines';
import { completePlan, planFor, type PlanResult } from '../../agent-result/definitions/plan/plan';
import { planContinue } from './plan.prompts';
import { ARTIFACTS } from '../contract/artifacts';
import type { Requirement } from '../../contract/documents/requirement-list';
import { correctCoverage, gapLines } from '../shared/planning/coverage-correction';
import { coverageOf } from '../shared/requirement-reads/requirement-coverage';
import { coverageUnits } from './coverage';
import { StarterExchange } from '../shared/starters/starter-exchange';
import { PlanConversation } from '../shared/planning/plan-conversation';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { splitFacts } from './task-depth';
import { answerMessages, type MessageDeps } from './messages';
import { SCREEN_CAPTURE, type ScreenCapture } from '../shared/screens/screen-capture';
import { SubtaskOps } from '../shared/subtasks/subtask-ops';
import { imagesDir } from '../../history/files/run-paths';
import { planItemParts } from '../../contract/documents/plan-item';
import { mockupRender } from './mockups/draw';
import { designRulesOf } from '../shared/git-work/project-rules';
import { repositoryScreens } from '../shared/screens/repository-screens';
import { askApproval } from './mockups/approval';
import { renderReferences } from './mockups/references';
import type { PlanLaunch, PlanReads, PlanVisit } from './visit-state';
import { launchPlan, type PlanLaunchDeps } from './visit-launch';

const INPUTS = {
  requirements: REQUIREMENTS_INPUT,
  questions: lateInput(ARTIFACTS.questions),
  answers: lateInput(ARTIFACTS.answers),
  impact: lateInput(ARTIFACTS.impact),
  researchResult: lateInput(ARTIFACTS.researchResult),
  planResult: lateInput(ARTIFACTS.planResult),
  requirementList: lateInput(ARTIFACTS.requirementList),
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
    ARTIFACTS.requirementCoverage,
    ARTIFACTS.requirementList,
  ];

  constructor(
    kernel: StepKernel,
    sandbox: SandboxService,
    door: AgentDoor,
    @Inject(SCREEN_CAPTURE) private readonly capture: ScreenCapture,
    @Optional() private readonly planChat?: PlanChatStore,
    @Optional() private readonly conversation?: PlanConversation,
    @Optional() private readonly subtasks?: SubtaskOps,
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
    const waiting = this.waitingForAnswers(ctx, visit, launch.result);
    if (waiting) {
      return waiting;
    }
    const approval = await this.mockupApproval(ctx, visit, launch, reads);
    if (approval) {
      return approval;
    }
    const coverage = visit.list ? await this.checkedCoverage(ctx, visit, launch, visit.list) : null;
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
    const mounts = mountsForStep(root(this.config), ctx.opened.run.key, names, ctx.opened.run.targetPath);
    const prior = await ctx.reread(ARTIFACTS.handoff);
    const impact = storedImpact(reads.researched, await ctx.reread(ARTIFACTS.impact));
    const { answers } = reads;
    const sections = withNamedFileLines(
      withImpact(withHandoff(answers.trim() ? [{ heading: 'Answers', body: answers }] : [], prior), impact),
      [input.requirements, answers, prior, impact].join('\n'),
      mounts,
    );
    const session = await this.sessionFor(ctx.opened.run);
    const limits = splitLimits(ctx.opened.run, this.config.env.SPLIT_MAX_TASKS);
    const added = await ctx.reread(ARTIFACTS.addedRepos);
    const list = await ctx.reread(ARTIFACTS.requirementList);
    const subtask = isSubtask(ctx.opened.run);
    const environment = mounts[0] ? (await repositoryScreens(mounts[0].hostPath))?.environment : undefined;
    const design = await designRulesOf(names, mounts);
    const round = await this.roundOf(ctx.opened.run);
    const asked = planFor({ split: limits.maySplit, subtask, screens: Boolean(environment) });
    return {
      names,
      mounts,
      impact,
      sections,
      session,
      limits,
      added,
      list,
      subtask,
      asked,
      environment,
      design,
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
      answered: Boolean(reads.answers.trim() && reads.planned?.question?.trim()),
      mayAsk: true,
      outputs: [{ artifact: ARTIFACTS.planResult, value: result }],
    });
    if (outcome.wait) return outcome;
    await ctx.write(ARTIFACTS.needs, '');
    // The questions the parent answered are closed once the plan goes on.
    if (reads.questions.trim()) await ctx.write(ARTIFACTS.questions, '');
    return outcome;
  }

  /** Renders the committed mockups of the screens the plan touches, for the steps after it. */
  private async references(
    ctx: ModelStepContext,
    visit: PlanVisit,
    result: PlanResult,
    items: string[],
  ): Promise<string[]> {
    const render = mockupRender(this.capture, ctx, visit);
    if (!render) return [];
    const files = items.flatMap((item) => planItemParts(item).files);
    return renderReferences(
      render,
      files,
      (result.mockups ?? []).map((mockup) => mockup.screen),
    );
  }

  private launchDeps(): PlanLaunchDeps {
    return {
      env: this.config.env,
      clock: this.clock,
      step: this.name,
      capture: this.capture,
      parentDocument: (run, kind) => this.parentDocument(run, kind),
      answeredQuestions: (run, answers) => this.answeredQuestions(run, answers),
    };
  }

  /** The wait of a run that is not a subtask and has questions for a person. */
  private waitingForAnswers(ctx: ModelStepContext, visit: PlanVisit, result: PlanResult): StepResult | null {
    const questionText = visit.subtask ? '' : renderQuestions(result.questions);
    if (!questionText) return null;
    return {
      route: { to: 'wait', reason: 'questions are open' },
      summary: `${ctx.opened.startedAt} plan waiting\n${questionText.trimEnd()}`,
      outputs: [
        { artifact: ARTIFACTS.questions, value: questionText },
        { artifact: ARTIFACTS.planResult, value: result },
      ],
    };
  }

  /**
   * The OK of the screens the plan drew, asked through the one question path. A question that waits for the person
   * leaves the run waiting on it. The planner's own answer is recorded as the person's would be, and the visit repeats,
   * so the agent keeps the mockup on an OK and redraws it on asked changes.
   */
  private async mockupApproval(
    ctx: ModelStepContext,
    visit: PlanVisit,
    launch: PlanLaunch,
    reads: PlanReads,
  ): Promise<StepResult | null> {
    const approval = visit.environment?.design?.approval;
    const { run, startedAt } = ctx.opened;
    const asks = launch.drawn().some(({ mockup }) => mockup.change !== 'small');
    if (!this.subtasks || !asks || (approval !== 'person' && approval !== 'planner')) return null;
    // Every question left from an earlier visit is answered by now, so a new ask is the only open one.
    if (reads.questions.trim()) await ctx.write(ARTIFACTS.questions, '');
    const ask = { run, approval, ops: this.subtasks, imagesRoot: imagesDir(this.config, run.key) };
    const asked = await askApproval(ask, launch.drawn());
    if (asked.kind === 'none') return null;
    if (asked.kind === 'waiting') {
      return {
        route: { to: 'wait', reason: 'questions are open' },
        summary: `${startedAt} the mockups wait for an OK`,
        outputs: [],
      };
    }
    return {
      route: { to: 'jump', step: 'plan' },
      summary: `${startedAt} the planner answered the mockups`,
      outputs: [],
    };
  }

  private checkedCoverage(
    ctx: ModelStepContext,
    visit: PlanVisit,
    launch: PlanLaunch,
    list: Requirement[],
  ): ReturnType<typeof correctCoverage<PlanResult>> {
    return correctCoverage(
      ctx,
      {
        mounts: visit.mounts,
        result: visit.asked,
        check: launch.check,
        continuePrompt: planContinue(),
        read: (value) => completePlan(value as Partial<PlanResult>),
        listOf: () => list,
        unitsOf: coverageUnits,
      },
      launch.result,
    );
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
    const result = coverage?.value ?? first;
    const gaps = gapLines(coverage?.problems ?? []);
    const graph = isSplit(result) ? buildGraph(result) : null;
    const fields = graph
      ? planFields(planItemsFromTasks(graph.tasks))
      : planFields(result.plan, result.name, result.overview);
    const missed = await this.references(ctx, visit, result, fields.items);
    const summary = renderSummary(result.summary, fields.items);
    const assumed = assumedQuestions?.length ? assumptions(renderQuestions(assumedQuestions)) : '';
    const notes = [...gaps, ...missed, ...(assumed ? [assumed] : [])];
    return {
      route: { to: 'next' },
      summary: [`${ctx.opened.startedAt} plan done`, ...fields.items, ...gaps, ...missed].join('\n'),
      outputs: [
        { artifact: ARTIFACTS.requirements, value: withPlan(input.requirements, fields) },
        { artifact: ARTIFACTS.planResult, value: result },
        ...(limits.maySplit ? splitOutputs(graph) : []),
        ...(coverage
          ? [{ artifact: ARTIFACTS.requirementCoverage, value: coverageOf(coverage.list, coverage.units) }]
          : []),
      ],
      handoff: notes.length > 0 ? [summary.trimEnd(), ...notes].join('\n') : summary,
      ...(limits.maySplit && graph ? { facts: splitFacts(graph.tasks) } : {}),
    };
  }

  /** What the messages of a person are answered with; null when the step has no plan chat or conversation. */
  private messageDeps(): MessageDeps | null {
    const { planChat, conversation } = this;
    if (!planChat || !conversation) return null;
    return {
      planChat,
      conversation,
      documents: this.documents,
      visits: this.visits,
      root: root(this.config),
      runtimeOf: (run) => this.profile(this.config.env, run).runtime,
      exchange: new StarterExchange(planChat, this.clock),
      parentOf: async (run) => {
        const parent = typeof run.parentRunId === 'number' ? await this.runs.findById(run.parentRunId) : null;
        return parent ? { run: parent, contract: await this.parentDocument(run, CONTRACT_KIND) } : null;
      },
    };
  }

  /** The number of this plan visit as text: the pictures of one visit share it. */
  private async roundOf(run: RunEntity): Promise<string> {
    const stats = await this.visits.listStats(run.id);
    return String(stats.filter((stat) => stat.step === this.name).length + 1);
  }

  /** A stored visit of the plan step itself makes this a re-plan (a planner's turn in the chat is no plan visit); the session records the last definition sent into the shared chat. */
  private async sessionFor(run: RunEntity) {
    const { runtime } = this.profile(this.config.env, run);
    const chat = await resumableChat(root(this.config), run.key, 'plan', runtime);
    const planVisit = await this.visits.hasStepVisit(run.id, 'plan');
    const continued = planVisit ? chat : null;
    const received = chat?.chatId ? (chat.resultName ?? null) : null;
    return { runtime, chat, received, goesOn: Boolean(continued?.chatId) };
  }
}
