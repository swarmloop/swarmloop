import { agentFor } from '../../config/agents/agents';
import type { RunEntity } from '../../history/entities';
import { Injectable, Optional } from '@nestjs/common';
import type { AgentProfile, InputSpec, StepCapabilities, StepInput, StepResult } from '../contract/step-contract';
import { StepKernel } from '../step-kernel';
import { SwarmloopEnv } from '../../config/env/env';
import { root } from '../../history/files/run-paths';
import { resumableChat } from '../../agent/run/session';
import { CONTRACT_KIND, isSubtask } from '../../contract/steps/subtask';
import { StepName } from '../../contract/steps/steps';
import { SandboxService } from '../../sandbox/sandbox.service';
import { AgentStep, instructionsInput, lateInput, ModelStepContext, REQUIREMENTS_INPUT } from '../agent-step';
import { projectRules } from '../shared/git-work/project-rules';
import { AgentDoor } from '../shared/agent-start/agent-door';
import { appendImpact, assumptions, withHandoff, withImpact } from '../shared/visits/handoff';
import { skillPrompt } from '../shared/prompts/skill-prompt';
import { appendAgents, plannerAgentsSection } from '../shared/planning/planner-agents';
import { unanswered } from '../shared/questions/answers';
import { askedAgain } from '../shared/questions/question-parts';
import { storedImpact } from '../shared/requirement-reads/research-reads';
import { checkedRepoNames, mountsForStep } from '../../git/repo-names';
import { planFields, readPlan, renderSummary, withPlan } from './record';
import { renderQuestions } from '../research/record';
import { buildGraph, isSplit, planItemsFromTasks, splitLimits, splitOutputs } from './tasks';
import { withNamedFileLines } from './named-file-lines';
import { completePlan, planFor, type PlanResult } from '../../agent-result/definitions/plan/plan';
import { resultPromptFor } from '../../agent-result/result-prompt';
import { planContinue, planFollowUp } from './plan.prompts';
import { ARTIFACTS } from '../contract/artifacts';
import type { Requirement } from '../../contract/documents/requirement-list';
import { correctCoverage, gapLines, requirementsSection } from '../shared/planning/coverage-correction';
import { coverageOf } from '../shared/requirement-reads/requirement-coverage';
import { coverageUnits } from './coverage';
import { planErrors } from '../shared/planning/plan-errors';
import { StarterExchange } from '../shared/starters/starter-exchange';
import { PlanConversation } from '../shared/planning/plan-conversation';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { splitFacts } from './task-depth';
import { answerMessages, finished, type MessageDeps } from './messages';
import type { PlanLaunch, PlanReads, PlanVisit } from './visit-state';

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
    @Optional() private readonly planChat?: PlanChatStore,
    @Optional() private readonly conversation?: PlanConversation,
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
    const launch = await this.launchPlan(input, ctx, reads, visit);
    const outcome = await this.subtaskExchange(ctx, reads, visit, launch.exchange, launch.result);
    if (outcome?.wait) {
      return outcome.wait;
    }
    const waiting = this.waitingForAnswers(ctx, visit, launch.result);
    if (waiting) {
      return waiting;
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
    const asked = planFor({ split: limits.maySplit, subtask });
    return { names, mounts, impact, sections, session, limits, added, list, subtask, asked };
  }

  /** The first prompt of the visit and the full prompt for another runtime, both ending with the added repos. */
  private promptsOf(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    reads: PlanReads,
    visit: PlanVisit,
  ): { first: string; briefFor: (target: string) => string } {
    const { names, mounts, impact, sections, session, limits, added, list, subtask, asked } = visit;
    const agents = plannerAgentsSection(this.config.env, ctx.opened.run, limits.maySplit);
    const fullFor = (target: string, chatReceived: string | null, resumed = false): string =>
      [
        skillPrompt(
          'plan',
          input.requirements,
          names,
          [...listed(sections, list, resumed && !subtask), agents],
          mounts,
          { split: limits.maySplit, rules: projectRules(names, mounts, target, resumed) },
        ),
        resultPromptFor(asked, chatReceived),
      ].join('\n\n');
    const chosen = session.goesOn
      ? appendAgents(
          appendImpact(planFollowUp(reads.answers, resultPromptFor(asked, session.received)), impact),
          this.config.env,
          ctx.opened.run,
          limits.maySplit,
        )
      : fullFor(session.runtime, session.received, Boolean(session.chat?.chatId));
    return {
      first: finished(chosen, added),
      briefFor: (other) => finished(fullFor(other, null), added),
    };
  }

  private async launchPlan(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    reads: PlanReads,
    visit: PlanVisit,
  ): Promise<PlanLaunch> {
    const { limits, subtask } = visit;
    const prompts = this.promptsOf(input, ctx, reads, visit);
    const exchange = new StarterExchange(undefined, this.clock);
    const contract = subtask ? await this.parentDocument(ctx.opened.run, CONTRACT_KIND) : null;
    // A question the person answered before is not asked again: the agent is told the answer.
    const record = await this.answeredQuestions(ctx.opened.run, reads.answers);
    const check = (value: unknown): string[] => {
      const read = completePlan(value as Partial<PlanResult>);
      return [
        ...planErrors(read, limits, subtask),
        ...exchange.check(ctx.opened.run, read, contract),
        ...(subtask ? [] : askedAgain(read.questions, record, this.name)),
      ];
    };
    const first = await ctx.launch({
      prompt: prompts.first,
      briefFor: prompts.briefFor,
      mounts: visit.mounts,
      continuePrompt: planContinue(),
      briefing: { continued: visit.session.goesOn },
      result: visit.asked,
      check,
    });
    return { result: completePlan(first.resultValue as Partial<PlanResult>), check, exchange };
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

  private done(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    visit: PlanVisit,
    coverage: Awaited<ReturnType<typeof correctCoverage<PlanResult>>> | null,
    first: PlanResult,
    assumedQuestions: Parameters<typeof renderQuestions>[0],
  ): StepResult {
    const { limits } = visit;
    const result = coverage?.value ?? first;
    const gaps = gapLines(coverage?.problems ?? []);
    const graph = isSplit(result) ? buildGraph(result) : null;
    const fields = graph
      ? planFields(planItemsFromTasks(graph.tasks))
      : planFields(result.plan, result.name, result.overview);
    const summary = renderSummary(result.summary, fields.items);
    const assumed = assumedQuestions?.length ? assumptions(renderQuestions(assumedQuestions)) : '';
    const notes = [...gaps, ...(assumed ? [assumed] : [])];
    return {
      route: { to: 'next' },
      summary: [`${ctx.opened.startedAt} plan done`, ...fields.items, ...gaps].join('\n'),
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

/**
 * The sections with the requirements list, unless the prompt resumes a chat that already holds it. Research answers the
 * list of a run in the chat the plan resumes; a subtask's list is built by the server, so that chat never held it.
 */
function listed(
  sections: { heading: string; body: string }[],
  list: Requirement[] | null | undefined,
  resumed: boolean,
): { heading: string; body: string }[] {
  return list && !resumed ? [...sections, requirementsSection(list)] : sections;
}
