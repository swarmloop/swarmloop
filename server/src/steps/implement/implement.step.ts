import { agentFor } from '../../config/agents/agents';
import type { RunEntity } from '../../history/entities';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AgentProfile, InputSpec, StepInput, StepResult } from '../contract/step-contract';
import { StepKernel } from '../step-kernel';
import { SwarmloopEnv } from '../../config/env/env';
import { root } from '../../history/files/run-paths';
import { resumableChat } from '../../agent/run/session';
import { CONTRACT_KIND, isSubtask, isEpic } from '../../contract/steps/subtask';
import { StepOptions } from '../../core/errors/pipeline-result';
import { StepName } from '../../contract/steps/steps';
import { SandboxService } from '../../sandbox/sandbox.service';
import { BaseTips } from '../shared/prompts/base-tips';
import { RunNames } from '../shared/reports/run-names';
import { RunAuthor } from '../shared/reports/run-author';
import { GitRulesWriter } from '../shared/git-work/git-rules-writer';
import { isPipelineReturn, withAddedRepos } from '../follow-up';
import { AgentStep, instructionsInput, lateInput, ModelStepContext, REQUIREMENTS_INPUT } from '../agent-step';
import { AgentDoor } from '../shared/agent-start/agent-door';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { RebasedPublisher } from '../shared/publishing/rebased-publisher';
import {
  pipelineAnswers,
  returnedNotes,
  textDocument,
  withContract,
  withHandoff,
  withSubtasks,
} from '../shared/visits/handoff';
import { currentPlan } from '../shared/planning/current-plan';
import { correctedPlan, renderSummary, requireApprovedPlan } from '../plan/record';
import { checkedRepoNames, mountsForStep } from '../../git/repo-names';
import { EnvironmentService } from '../../environment/environment.service';
import { storedPlan } from '../step';
import type { RuntimeName } from '../../integrations/agent-runtime/runtime-name';
import { settleRebase } from './conflicts/rebase';
import type { RebaseDeps } from './conflicts/rebase-resolved';
import { assertUncommitted, worktreeStatus } from '../../git/worktree-git';
import { unchangedSincePipeline } from '../pipeline/report/report';
import { implementAsk, implementFollowUp, planAmendment, resultTextFor } from './implement.prompts';
import { amendmentOf } from '../shared/planning/amendment';
import { implementExchange, withAssumptions } from './asking/asks';
import { answerFollowUp, answerSection, readAnswer } from './asking/question';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { gitRulesNoteOutputs, renderCause, renderImplementation, withReturnNotes } from './state/record';
import { retryUnchangedPipeline } from './returns/pipeline-return';
import { ARTIFACTS } from '../contract/artifacts';
import type { StepSnapshot } from '../step';
import type { PipelineResult } from '../../core/errors/pipeline-result';
import { SplitImplementStep } from './split-implement.step';
import type { Followed, FirstLaunch, VisitPrompt, VisitStart } from './state/produce-state';
import { splitMarker } from './state/produce-state';
import { designRulesOf } from '../shared/git-work/project-rules';
import { fullPromptBuilder, receivedOf } from './visit-prompt';
import { rerunChecks } from './returns/check-reruns';
import { launchFirst } from './visit-launch';
import { referenceImages, renderOffer } from './screen-renders';
import { judgedLooks } from '../shared/screens/look-judgement';
import { SCREEN_CAPTURE, type ScreenCapture } from '../shared/screens/screen-capture';

const INPUTS = {
  requirements: REQUIREMENTS_INPUT,
  planResult: lateInput(ARTIFACTS.planResult),
  planImproveResult: lateInput(ARTIFACTS.planImproveResult),
  // Shown as an input card of the window; the prompt does not carry the coverage.
  requirementCoverage: { artifact: ARTIFACTS.requirementCoverage, need: 'optional' },
  implementationResult: lateInput(ARTIFACTS.implementationResult),
  implementationImproveResult: lateInput(ARTIFACTS.implementationImproveResult),
  returns: lateInput(ARTIFACTS.issues),
  checksTree: lateInput(ARTIFACTS.checksTree),
  checkPages: lateInput(ARTIFACTS.checkPages),
  repos: lateInput(ARTIFACTS.repos),
  rebaseConflict: lateInput(ARTIFACTS.rebaseConflict),
  addedRepos: lateInput(ARTIFACTS.addedRepos),
  pipelineRef: lateInput(ARTIFACTS.pipelineRef),
  instructions: instructionsInput('implement'),
} as const satisfies InputSpec;

@Injectable()
export class ImplementStep extends AgentStep<typeof INPUTS> {
  readonly inputs = INPUTS;
  readonly name: StepName = 'implement';
  readonly outputs = [
    ARTIFACTS.implementation,
    ARTIFACTS.implementationResult,
    ARTIFACTS.rebaseResolutionResult,
    ARTIFACTS.requirements,
    ARTIFACTS.pipelineRef,
    ARTIFACTS.ciRerun,
    ARTIFACTS.unfixedIssue,
    ARTIFACTS.rebaseConflict,
    ARTIFACTS.rebaseMergeSkip,
    ARTIFACTS.subtasks,
    ARTIFACTS.contract,
    ARTIFACTS.keep,
    ARTIFACTS.subtaskQuestions,
    ARTIFACTS.questionParts,
    ARTIFACTS.needs,
    ARTIFACTS.gitRulesNote,
    ARTIFACTS.starterTaken,
    ARTIFACTS.mergeLook,
    ARTIFACTS.epicRound,
  ];

  constructor(
    kernel: StepKernel,
    sandbox: SandboxService,
    private readonly publisher: RebasedPublisher,
    door: AgentDoor,
    private readonly environments: EnvironmentService,
    private readonly split: SplitImplementStep,
    private readonly runNames: RunNames,
    private readonly runAuthor: RunAuthor,
    private readonly gitRules: GitRulesWriter,
    private readonly checkouts: CheckoutRepository,
    @Optional() private readonly planChat?: PlanChatStore,
    @Optional() @Inject(SCREEN_CAPTURE) private readonly capture?: ScreenCapture,
  ) {
    super(kernel, sandbox, door);
  }

  /**
   * The implement of a run the planner split is the server's passes over its subtasks, not an agent. Once every task
   * is settled, a defect return from a later step is fixed by the agent on the merged feature branch. A parked
   * conflict of the run's own branch, and a return from the round that checks its resolution, go to the agent
   * whatever the state of the tasks. A final review that marks requirements missing is the split pass's: it becomes a task of the list.
   */
  override async execute(key: string, options: StepOptions = {}, snapshot?: StepSnapshot): Promise<PipelineResult> {
    const run = await this.runs.findRun(key);
    return (await this.split.runner(run)) === 'agent'
      ? super.execute(key, options, snapshot)
      : this.split.execute(key, options, snapshot);
  }

  /** The split pass launches no agent, so it is not an agent start. */
  async launchesAgent(key: string): Promise<boolean> {
    return (await this.split.runner(await this.runs.findRun(key))) === 'agent';
  }

  override missingInput(key: string): Promise<string | null> {
    return storedPlan(this.documents, key);
  }

  protected profile(env: SwarmloopEnv, run?: RunEntity | null): AgentProfile {
    return {
      ...agentFor(env, run ?? null, 'implement'),
      mode: 'agent',
      tools: 'write',
      timeLimitMs: env.IMPLEMENT_TIMEOUT_MS,
      session: 'resume',
    };
  }

  protected async produce(input: StepInput<typeof INPUTS>, ctx: ModelStepContext): Promise<StepResult> {
    const start = await this.startOf(ctx);
    const settled = await this.settleConflict(input, ctx, start);
    if (settled) {
      return settled;
    }
    // A conflict launch took the answer it carried: what is read now is for the checklist.
    const prompt = await this.promptOf(input, ctx, start);
    const contract = isSubtask(ctx.opened.run) ? await this.parentDocument(ctx.opened.run, CONTRACT_KIND) : null;
    const deps = {
      config: this.config,
      clock: this.clock,
      environments: this.environments,
      documents: this.documents,
      planChat: this.planChat,
      agentSteps: this.door.agentSteps,
      step: this.name,
      contract,
      capture: this.capture,
    };
    const first = await launchFirst(deps, ctx, start, prompt);
    const asks = await implementExchange(
      first.exchange,
      ctx,
      { answered: Boolean(prompt.answer), mayAsk: first.mayQuestion },
      first.value,
    );
    if (asks.wait) {
      return asks.wait;
    }
    if (isSubtask(ctx.opened.run)) await ctx.write(ARTIFACTS.needs, '');
    const followed = await this.followUps(input, ctx, start, first);
    if ('stop' in followed) {
      return followed.stop;
    }
    return this.concluded(input, ctx, start, followed, asks.assumed);
  }

  private async startOf(ctx: ModelStepContext): Promise<VisitStart> {
    const { key } = ctx.opened.run;
    const current = await currentPlan(this.documents, key);
    const plan = requireApprovedPlan(current);
    const names = checkedRepoNames((await ctx.reread(ARTIFACTS.repos)) ?? []);
    const mounts = mountsForStep(root(this.config), key, names, ctx.opened.run.targetPath);
    const notes = await returnedNotes(this.documents, ctx.opened.run.id);
    const merged = await this.mergedSections(ctx);
    const handoff = await ctx.reread(ARTIFACTS.handoff);
    const branch = await this.runNames.branchOf(ctx.opened.run, names);
    const { runtime } = this.profile(this.config.env, ctx.opened.run);
    return { key, current, plan, names, mounts, notes, merged, handoff, branch, runtime };
  }

  /** The subtask list and contract of a split run, then the amendment its answers made. */
  private async mergedSections(ctx: ModelStepContext): Promise<VisitStart['merged']> {
    const split = isEpic(ctx.opened.run)
      ? withSubtasks(withContract([], await ctx.reread(ARTIFACTS.contract)), await ctx.reread(ARTIFACTS.subtasks))
      : [];
    return [...split, ...planAmendment(await amendmentOf(this.documents, this.visits, ctx.opened.run))];
  }

  /** Resolves a parked conflict of the run's own branch. Returns its result, or null when there is none. */
  private async settleConflict(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    start: VisitStart,
  ): Promise<StepResult | null> {
    const { marker, storedStderr } = splitMarker(((await ctx.reread(ARTIFACTS.rebaseConflict)) ?? '').trim());
    return settleRebase(
      this.rebaseDeps(start.runtime),
      input.requirements,
      ctx,
      marker,
      start.names,
      start.branch,
      storedStderr,
      await readAnswer(this.planChat, start.key, this.name),
    );
  }

  private async promptOf(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    start: VisitStart,
  ): Promise<VisitPrompt> {
    const { key } = start;
    const answer = await readAnswer(this.planChat, key, this.name);
    const sections = [
      ...withHandoff(withReturnNotes([{ heading: 'Plan', body: start.plan }], start.notes), start.handoff),
      ...start.merged,
      ...(answer ? [answerSection(answer)] : []),
    ];
    const subtask = isSubtask(ctx.opened.run);
    const pages = (await ctx.reread(ARTIFACTS.checkPages)) ?? [];
    const renders = await renderOffer(
      start.mounts,
      pages,
      () => referenceImages(this.config, key),
      () =>
        judgedLooks(
          { config: this.config, runs: this.kernel.runs, documents: this.kernel.documents },
          ctx.opened.run,
          start.mounts,
          pages,
        ),
    );
    const ask = implementAsk(start.notes, subtask, renders);
    const design = await designRulesOf(start.mounts, pages);
    const fullFor = fullPromptBuilder(
      'implement',
      input.requirements,
      start.names,
      sections,
      start.mounts,
      ask,
      design,
      renders !== null,
    );
    const full = fullFor(start.runtime);
    const added = await ctx.reread(ARTIFACTS.addedRepos);
    const continued = await resumableChat(this.door.agentSteps, root(this.config), key, 'implement', start.runtime);
    const received = receivedOf(continued);
    const followUp = answer
      ? answerFollowUp(answer, resultTextFor(ask, received))
      : implementFollowUp(start.plan, start.notes, start.merged, received, subtask, renders);
    const basePrompt = withAddedRepos(continued?.chatId ? followUp : full, added);
    return { answer, ask, fullFor, full, added, continued, basePrompt, renders };
  }

  /** The answers to a pipeline return that left the files unchanged, then the reruns of the failed checks. */
  private async followUps(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    start: VisitStart,
    first: FirstLaunch,
  ): Promise<Followed | { stop: StepResult }> {
    const { mounts, notes, branch } = start;
    const { workplace } = first;
    // The newest checklist an answer of this visit corrected.
    let state: Followed = { value: first.value, corrected: first.value.plan?.length ? first.value.plan : undefined };
    const unchanged = async (): Promise<boolean> =>
      (await unchangedSincePipeline(await ctx.reread(ARTIFACTS.pipelineRef), mounts, this.checkouts)) ??
      (await workplace.snapshot(mounts)) === workplace.before;
    const pipelineReturn = isPipelineReturn(notes);
    const answers = pipelineReturn ? await pipelineAnswers(this.documents, ctx.opened.run) : null;
    if (answers && (await unchanged())) {
      const outcome = await retryUnchangedPipeline(
        {
          ctx,
          events: this.kernel.stepEvents,
          step: this.name,
          requirements: input.requirements,
          items: start.current?.items ?? [],
          plan: state.corrected,
          notes,
          ...answers,
          documents: this.documents,
          mounts,
          origins: this.checkouts,
          workplace: workplace.sameWorkplace,
          executionRules: workplace.executionRules,
          unchanged,
          assertUncommitted: () => assertUncommitted(mounts, branch, workplace.heads),
        },
        state.value,
      );
      if ('stop' in outcome) {
        return outcome;
      }
      state = { value: outcome.value, corrected: outcome.plan };
    }
    return rerunChecks(this.environments, ctx, start, first, state, pipelineReturn);
  }

  private async concluded(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    start: VisitStart,
    { value, corrected }: Followed,
    assumed: string[],
  ): Promise<StepResult> {
    const { current, mounts } = start;
    const body = renderImplementation(value.implementation);
    const change = correctedPlan(input.requirements, corrected, current?.items ?? []);
    const reasons = renderSummary(value.summary, value.implementation);
    const why = change ? `${reasons.trimEnd()}\n${change.handoff}` : reasons;
    const note = await this.gitRules.write(mounts, value.gitRules);
    const summary = withAssumptions(value.cause?.length ? `${renderCause(value.cause)}${why}` : why, assumed);
    const status = await worktreeStatus(mounts);
    return {
      route: { to: 'next' },
      summary: `${ctx.opened.startedAt} implement done\n${body.trimEnd()}\n${status}`,
      outputs: [
        { artifact: ARTIFACTS.implementation, value: body },
        // The checklist in force goes with the result, so a later result without a correction keeps it for `currentPlan`.
        { artifact: ARTIFACTS.implementationResult, value: { ...value, plan: corrected ?? current?.items } },
        ...gitRulesNoteOutputs(note),
      ],
      handoff: summary,
      visit: change ? { documents: [textDocument(ARTIFACTS.requirements.kind, change.requirements)] } : undefined,
    };
  }

  private rebaseDeps(runtime: RuntimeName): RebaseDeps {
    return {
      config: this.config,
      documents: this.documents,
      flows: this.flows,
      publisher: this.publisher,
      checkouts: this.checkouts,
      tips: new BaseTips(this.runs, this.documents),
      names: this.runNames,
      author: this.runAuthor,
      environments: this.environments,
      step: this.name,
      runtime,
      chat: this.planChat,
      clock: this.clock,
    };
  }
}
