import { agentFor } from '../../config/agents/agents';
import type { RunEntity } from '../../history/entities';
import { Injectable, Optional } from '@nestjs/common';
import type { AgentProfile, ArtifactValue, InputSpec, Route, StepInput, StepResult } from '../contract/step-contract';
import { StepKernel } from '../step-kernel';
import { SwarmloopEnv } from '../../config/env/env';
import { raisesEffort, type Effort } from '../../contract/steps/effort';
import { isSubtask } from '../../contract/steps/subtask';
import { clearEpic, markEpic } from '../../history/run-state';
import { root } from '../../history/files/run-paths';
import { resumableChat } from '../../agent/run/session';
import { StepName } from '../../contract/steps/steps';
import { SandboxService } from '../../sandbox/sandbox.service';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { withAddedRepos } from '../follow-up';
import { AgentStep, instructionsInput, lateInput, ModelStepContext, REQUIREMENTS_INPUT } from '../agent-step';
import { planAmended } from '../shared/planning/amendment';
import { designRulesOf, skillInstructionsFor } from '../shared/git-work/project-rules';
import type { RuntimeName } from '../../integrations/agent-runtime/runtime-name';
import { AgentDoor } from '../shared/agent-start/agent-door';
import { RepositoryDocs } from '../shared/subtasks/repository-docs';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { appendImpact, appendMechanisms, withHandoff, withImpact, withMechanisms } from '../shared/visits/handoff';
import { skillMessage } from '../shared/prompts/skill-prompt';
import { appendAgents, plannerAgentsSection } from '../shared/planning/planner-agents';
import { checkedRepoNames } from '../../git/repo-names';
import { RepositoryAccess } from '../shared/git-work/repository-access';
import { renderSummary, withPlan } from '../plan/record';
import { isSplit, planItemsFromTasks, splitLimits, splitOutputs } from '../plan/tasks';
import { splitFacts } from '../plan/task-depth';
import { mergeTasks, planImproveContinue, planImproveFollowUp } from './plan-improve.prompts';
import {
  completePlanImprove,
  planImproveFor,
  type PlanImproveResult,
} from '../../agent-result/definitions/plan/improve';
import { resultPromptFor } from '../../agent-result/result-prompt';
import { currentPlan, holdsPlan, PLAN_KINDS } from '../shared/planning/current-plan';
import type { HeldInputs } from '../contract/input-reader';
import { renderKeep } from '../shared/prompts/keep-lines';
import { storedImpact, storedMechanisms } from '../shared/requirement-reads/research-reads';
import { ARTIFACTS } from '../contract/artifacts';
import { correctCoverage, gapLines, requirementsSection } from '../shared/planning/coverage-correction';
import type { Requirement } from '../../contract/documents/requirement-list';
import { coverageOf, type CoverageUnit } from '../shared/requirement-reads/requirement-coverage';
import { improveUnits, mergedList } from './coverage';
import { plannedGraph } from './tasks';
import { improveErrors } from './improve-errors';
import type { ImproveStart } from './visit-state';
import {
  checkedPagesOf,
  offeredLooks,
  pageChangeErrors,
  pageWrite,
  recordPageChanges,
} from '../shared/screens/page-changes';

const INPUTS = {
  requirements: REQUIREMENTS_INPUT,
  repos: lateInput(ARTIFACTS.repos),
  impact: lateInput(ARTIFACTS.impact),
  mechanisms: lateInput(ARTIFACTS.mechanisms),
  researchResult: lateInput(ARTIFACTS.researchResult),
  addedRepos: lateInput(ARTIFACTS.addedRepos),
  subtasks: lateInput(ARTIFACTS.subtasks),
  contract: lateInput(ARTIFACTS.contract),
  planResult: lateInput(ARTIFACTS.planResult),
  planImproveResult: lateInput(ARTIFACTS.planImproveResult),
  implementationResult: lateInput(ARTIFACTS.implementationResult),
  implementationImproveResult: lateInput(ARTIFACTS.implementationImproveResult),
  keep: lateInput(ARTIFACTS.keep),
  requirementList: lateInput(ARTIFACTS.requirementList),
  requirementCoverage: lateInput(ARTIFACTS.requirementCoverage),
  checkPages: lateInput(ARTIFACTS.checkPages),
  instructions: instructionsInput('plan-improve'),
} as const satisfies InputSpec;

@Injectable()
export class PlanImproveStep extends AgentStep<typeof INPUTS> {
  readonly inputs = INPUTS;
  readonly name: StepName = 'plan-improve';
  readonly outputs = [
    ARTIFACTS.requirements,
    ARTIFACTS.subtasks,
    ARTIFACTS.keep,
    ARTIFACTS.contract,
    ARTIFACTS.planImproveResult,
    ARTIFACTS.requirementList,
    ARTIFACTS.requirementCoverage,
    ARTIFACTS.checkPages,
  ];

  constructor(
    kernel: StepKernel,
    sandbox: SandboxService,
    door: AgentDoor,
    private readonly repositoryDocs: RepositoryDocs,
    private readonly access: RepositoryAccess,
    @Optional() private readonly planChat?: PlanChatStore,
  ) {
    super(kernel, sandbox, door);
  }

  protected profile(env: SwarmloopEnv, run?: RunEntity | null): AgentProfile {
    return {
      ...agentFor(env, run ?? null, 'plan-improve'),
      mode: 'plan',
      tools: 'plan',
      timeLimitMs: env.PLAN_TIMEOUT_MS,
      session: 'resume',
    };
  }

  protected override checkedKinds(): string[] {
    return PLAN_KINDS;
  }

  protected override missingIn(held: HeldInputs): string | null {
    return holdsPlan((kind) => held.body(kind)) ? null : 'plan';
  }

  protected async produce(input: StepInput<typeof INPUTS>, ctx: ModelStepContext): Promise<StepResult> {
    const start = await this.startOf(ctx);
    const { tasks, contract, limits, list, mechanisms, names, readOnly, pages, looks } = start;
    const asked = planImproveFor(limits.maySplit, { pageChanges: pages.offered });
    const prompts = await this.promptsOf(input, ctx, start, asked);
    const check = (raw: unknown): string[] => {
      const value = completePlanImprove(raw as Partial<PlanImproveResult>);
      return [
        ...improveErrors(value, limits, list, { tasks, contract, mechanisms, names, readOnly }),
        ...pageChangeErrors(pages, value.pageChanges ?? [], looks),
      ];
    };
    const agentResult = await ctx.launch({
      prompt: prompts.first,
      briefFor: prompts.briefFor,
      instructionsFor: prompts.instructionsFor,
      mounts: start.mounts,
      continuePrompt: planImproveContinue(),
      result: asked,
      check,
    });
    const answered = completePlanImprove(agentResult.resultValue as Partial<PlanImproveResult>);
    const stored = (await ctx.reread(ARTIFACTS.requirementCoverage)) ?? [];
    const coverage = list
      ? await correctCoverage(
          ctx,
          {
            mounts: start.mounts,
            result: asked,
            check,
            instructionsFor: prompts.instructionsFor,
            continuePrompt: planImproveContinue(),
            read: (raw) => completePlanImprove(raw as Partial<PlanImproveResult>),
            listOf: (result) => mergedList(mergedList(list, answered), result),
            unitsOf: (result) => improveUnits(result, stored),
          },
          answered,
        )
      : null;
    return this.done(input, ctx, start, { coverage, value: coverage?.value ?? answered, agent: agentResult.agent });
  }

  private async startOf(ctx: ModelStepContext): Promise<ImproveStart> {
    const { key } = ctx.opened.run;
    const plan = await currentPlan(this.documents, key);
    if (!plan) {
      throw new SwarmloopError('plan is missing');
    }
    const names = checkedRepoNames((await ctx.reread(ARTIFACTS.repos)) ?? []);
    const mounts = await this.access.mounts(ctx.opened.run, root(this.config), key, names, ctx.opened.run.targetPath);
    const readOnly = await this.access.readOnlyAmong(ctx.opened.run, names);
    const prior = await ctx.reread(ARTIFACTS.handoff);
    const { runtime } = this.profile(this.config.env, ctx.opened.run);
    const continued = await resumableChat(this.door.agentSteps, root(this.config), key, 'plan-improve', runtime);
    const researched = await ctx.reread(ARTIFACTS.researchResult);
    const impact = storedImpact(researched, await ctx.reread(ARTIFACTS.impact));
    const mechanismsText = storedMechanisms(researched, await ctx.reread(ARTIFACTS.mechanisms));
    // A plan amended after implement started may not split, as a subtask's plan may not.
    const base = splitLimits(ctx.opened.run, this.config.env);
    const limits = (await planAmended(this.documents, this.visits, ctx.opened.stats, ctx.opened.run))
      ? { ...base, maySplit: false }
      : base;
    const tasks = limits.maySplit ? ((await ctx.reread(ARTIFACTS.subtasks)) ?? []) : [];
    const contract = tasks.length > 0 ? ((await ctx.reread(ARTIFACTS.contract)) ?? '') : '';
    const keep = tasks.length > 0 ? ((await ctx.reread(ARTIFACTS.keep)) ?? []) : [];
    const list = await ctx.reread(ARTIFACTS.requirementList);
    const mechanisms = researched?.mechanisms ?? [];
    const pages = await checkedPagesOf(ctx, mounts);
    const looks = await offeredLooks(pages, ctx.opened.run, {
      config: this.config,
      runs: this.runs,
      documents: this.documents,
    });
    return {
      pages,
      looks,
      plan,
      names,
      readOnly,
      mounts,
      prior,
      runtime,
      continued,
      impact,
      mechanisms,
      mechanismsText,
      limits,
      tasks,
      contract,
      keep,
      list,
    };
  }

  /** The first prompt of the visit, the full prompt for a new chat on another agent (both ending with the added repos) and the agent's instructions. */
  private async promptsOf(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    start: ImproveStart,
    asked: ReturnType<typeof planImproveFor>,
  ): Promise<{ first: string; briefFor: () => string; instructionsFor: (runtime: RuntimeName) => string }> {
    const { names, mounts, prior, impact, mechanismsText, limits, list, continued } = start;
    const { maySplit } = limits;
    const splitSections = splitSectionsOf(start);
    const design = await designRulesOf(mounts);
    const fullFor = (received: string | null, resumed = false): string =>
      [
        skillMessage(
          'plan-improve',
          input.requirements,
          names,
          withMechanisms(
            withImpact(
              withHandoff(
                [
                  { heading: 'Plan', body: JSON.stringify(start.plan, null, 2) },
                  ...splitSections,
                  ...(list && !resumed ? [requirementsSection(list)] : []),
                  plannerAgentsSection(this.config.env, ctx.opened.run, maySplit),
                ],
                prior,
              ),
              impact,
            ),
            mechanismsText,
          ),
          mounts,
          { split: maySplit },
        ),
        resultPromptFor(asked, received),
      ].join('\n\n');
    const added = await ctx.reread(ARTIFACTS.addedRepos);
    const received = continued?.chatId ? (continued.resultName ?? null) : null;
    const chosen =
      continued?.chatId && !maySplit
        ? appendAgents(
            appendMechanisms(
              appendImpact(planImproveFollowUp(resultPromptFor(asked, received)), impact),
              mechanismsText,
            ),
            this.config.env,
            ctx.opened.run,
            maySplit,
          )
        : fullFor(received, Boolean(continued?.chatId));
    return {
      first: withAddedRepos(chosen, added),
      briefFor: () => withAddedRepos(fullFor(null), added),
      instructionsFor: skillInstructionsFor('plan-improve', names, mounts, design, { split: maySplit }),
    };
  }

  private async done(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    start: ImproveStart,
    answer: {
      coverage: Awaited<ReturnType<typeof correctCoverage<PlanImproveResult>>> | null;
      value: PlanImproveResult;
      agent: Awaited<ReturnType<ModelStepContext['launch']>>['agent'];
    },
  ): Promise<StepResult> {
    const { plan, tasks, list, pages, looks } = start;
    const { coverage, value } = answer;
    const written = pageWrite(pages, value.pageChanges ?? [], looks);
    // A split answer is written back as tasks. A plan answer turns a split back into one plan, and an empty one keeps it.
    const graph = isSplit(value) ? plannedGraph(tasks, value, await this.repositoryDocs.of(start.names)) : null;
    const items = graph ? planItemsFromTasks(graph.tasks) : value.plan;
    // The record keeps the four plan fields; the places the plan keeps apart stay in its results, so they are not stored twice.
    const next = {
      name: plan.name,
      overview: plan.overview,
      items: items.length > 0 ? items : plan.items,
      decision: 'approve' as const,
    };
    const route = this.epicRoute(
      ctx.opened.run,
      !!graph,
      (answer.agent ?? this.profile(this.config.env, ctx.opened.run)).effort,
    );
    await recordPageChanges(this.planChat, ctx.opened.run.key, next.items, written.changes, this.clock.iso());
    return {
      route: await this.takingMessage(route, ctx.opened.run),
      summary: `${ctx.opened.startedAt} plan-improve done\n${next.items.join('\n')}`,
      outputs: [
        { artifact: ARTIFACTS.requirements, value: withPlan(input.requirements, next) },
        { artifact: ARTIFACTS.planImproveResult, value },
        ...written.outputs,
        ...(tasks.length > 0 || graph ? splitOutputs(graph) : []),
        ...(coverage ? coverageOutputs(coverage.list, coverage.units, list ?? []) : []),
      ],
      handoff:
        [renderSummary(value.summary, next.items).trimEnd(), ...gapLines(coverage?.problems ?? [])].join('\n') + '\n',
      ...(graph ? { facts: splitFacts(graph.tasks) } : {}),
    };
  }

  /**
   * A plan that checked ok while a person's message waits goes back to the plan step, whose next visit takes it. The
   * plan step takes it in its own chat, so a run without that chat goes on and the message waits.
   */
  private async takingMessage(route: Route, run: RunEntity): Promise<Route> {
    if (route.to !== 'next' || ((await this.planChat?.pending(run.key))?.length ?? 0) === 0) return route;
    const { runtime } = agentFor(this.config.env, run, 'plan');
    return (await resumableChat(this.door.agentSteps, root(this.config), run.key, 'plan', runtime))?.chatId
      ? { to: 'jump', step: 'plan' }
      : route;
  }

  /**
   * A fresh split of a run marks it an epic, whatever EPIC_EFFORT is, and plans once more only when the epic effort
   * raises the effort the agent just ran at. An answer that does not split clears the mark.
   */
  private epicRoute(run: RunEntity, split: boolean, ran: Effort | undefined): Route {
    if (!split) {
      if (run.epicAt) clearEpic(run);
      return { to: 'next' };
    }
    if (!run.epicAt && !isSubtask(run)) {
      markEpic(run, this.clock.iso());
      return raisesEffort(agentFor(this.config.env, run, 'plan-improve').effort, ran)
        ? { to: 'jump', step: 'plan-improve' }
        : { to: 'next' };
    }
    return { to: 'next' };
  }
}

/** The merged list when the answer changed it, and the coverage of every requirement. */
function coverageOutputs(list: Requirement[], units: CoverageUnit[], stored: Requirement[]): ArtifactValue[] {
  return [
    ...(JSON.stringify(list) === JSON.stringify(stored) ? [] : [{ artifact: ARTIFACTS.requirementList, value: list }]),
    { artifact: ARTIFACTS.requirementCoverage, value: coverageOf(list, units) },
  ];
}

/** The contract and the started tasks, what to keep, and a merge once when the plan has more tasks than the limit. */
function splitSectionsOf({ tasks, contract, keep, limits }: ImproveStart): { heading: string; body: string }[] {
  if (tasks.length === 0) return [];
  return [
    { heading: 'Contract', body: contract },
    { heading: 'Tasks', body: JSON.stringify(tasks, null, 2) },
    ...(keep.length > 0 ? [{ heading: 'Keep', body: renderKeep(keep) }] : []),
    // A plan over the limit is merged once; a merge that still does not fit goes back to the agent like any other error.
    ...(tasks.length > limits.maxTasks ? [{ heading: 'Merge', body: mergeTasks(tasks.length, limits.maxTasks) }] : []),
  ];
}
