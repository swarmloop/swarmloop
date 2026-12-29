import { agentFor } from '../../config/agents/agents';
import type { RunEntity } from '../../history/entities';
import { Injectable, Optional } from '@nestjs/common';
import type { AgentProfile, InputSpec, StepInput, StepResult } from '../contract/step-contract';
import { StepKernel } from '../step-kernel';
import { SwarmloopEnv } from '../../config/env/env';
import { root } from '../../history/files/run-paths';
import { resumableChat } from '../../agent/run/session';
import { isSubtask } from '../../contract/steps/subtask';
import { StepName } from '../../contract/steps/steps';
import { SandboxService } from '../../sandbox/sandbox.service';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { RunNames } from '../shared/reports/run-names';
import { GitRulesWriter } from '../shared/git-work/git-rules-writer';
import { withEnvironment } from '../../environment/project/note';
import { withAddedRepos } from '../follow-up';
import { AgentStep, instructionsInput, lateInput, ModelStepContext, REQUIREMENTS_INPUT } from '../agent-step';
import { AgentDoor } from '../shared/agent-start/agent-door';
import { returnedNotes, textDocument, withHandoff } from '../shared/visits/handoff';
import { currentPlan, plannedFiles } from '../shared/planning/current-plan';
import { correctedPlan, renderSummary, requireApprovedPlan } from '../plan/record';
import { type ImplementationImproveResult } from '../../agent-result/definitions/implementation/improve';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { checkedRepoNames } from '../../git/repo-names';
import { EnvironmentService } from '../../environment/environment.service';
import { agentWorkplace, projectFor } from '../shared/agent-start/agent-environment';
import { assertUncommitted, worktreeStatus } from '../../git/worktree-git';
import { RepositoryAccess, writtenMounts } from '../shared/git-work/repository-access';
import { stepHeads } from './state/workplace';
import { implementImproveAsk, implementImproveFollowUp, resultTextFor } from './implement.prompts';
import { answerFollowUp, answerSection, mayAsk, readAnswers, takeAnswers } from './asking/question';
import { withAssumptions } from './asking/asks';
import { StarterExchange } from '../shared/starters/starter-exchange';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import {
  firstPass,
  gitRulesNoteOutputs,
  learnedRulesOutputs,
  renderCause,
  renderImplementation,
  withReturnNotes,
} from './state/record';
import { ARTIFACTS } from '../contract/artifacts';
import { designRulesOf } from '../shared/git-work/project-rules';
import { fullPromptBuilder, receivedOf } from './visit-prompt';
import { withStepServices } from './state/services-launch';
import { LiveHub } from '../../live/live.hub';
import { StartWaits } from '../shared/agent-start/start-waits';

const INPUTS = {
  requirements: REQUIREMENTS_INPUT,
  planResult: lateInput(ARTIFACTS.planResult),
  planImproveResult: lateInput(ARTIFACTS.planImproveResult),
  implementationResult: lateInput(ARTIFACTS.implementationResult),
  implementationImproveResult: lateInput(ARTIFACTS.implementationImproveResult),
  implementation: { ...lateInput(ARTIFACTS.implementation), need: 'start' },
  answeredQuestions: lateInput(ARTIFACTS.answeredQuestions),
  returns: lateInput(ARTIFACTS.issues),
  repos: lateInput(ARTIFACTS.repos),
  addedRepos: lateInput(ARTIFACTS.addedRepos),
  instructions: instructionsInput('implement-improve'),
} as const satisfies InputSpec;

@Injectable()
export class ImplementImproveStep extends AgentStep<typeof INPUTS> {
  readonly inputs = INPUTS;
  readonly name: StepName = 'implement-improve';
  readonly outputs = [
    ARTIFACTS.implementation,
    ARTIFACTS.implementationResult,
    ARTIFACTS.implementationImproveResult,
    ARTIFACTS.requirements,
    ARTIFACTS.gitRulesNote,
    ARTIFACTS.learnedGitRules,
  ];

  constructor(
    kernel: StepKernel,
    sandbox: SandboxService,
    door: AgentDoor,
    private readonly environments: EnvironmentService,
    private readonly runNames: RunNames,
    private readonly gitRules: GitRulesWriter,
    private readonly access: RepositoryAccess,
    @Optional() private readonly planChat?: PlanChatStore,
    @Optional() private readonly live?: LiveHub,
    @Optional() private readonly startWaits?: StartWaits,
  ) {
    super(kernel, sandbox, door);
  }

  protected profile(env: SwarmloopEnv, run?: RunEntity | null): AgentProfile {
    return {
      ...agentFor(env, run ?? null, 'implement-improve'),
      mode: 'agent',
      tools: 'write',
      timeLimitMs: env.IMPLEMENT_TIMEOUT_MS,
      session: 'resume',
    };
  }

  protected async produce(input: StepInput<typeof INPUTS>, ctx: ModelStepContext): Promise<StepResult> {
    const { key } = ctx.opened.run;
    const current = await currentPlan(this.documents, key);
    const plan = requireApprovedPlan(current);
    const pass = await firstPass(ctx, this.documents);
    if (!pass?.implementation.length) {
      throw new SwarmloopError('implementation is missing');
    }
    const names = checkedRepoNames((await ctx.reread(ARTIFACTS.repos)) ?? []);
    const mounts = await this.access.mounts(ctx.opened.run, root(this.config), key, names, ctx.opened.run.targetPath);
    const returned = await returnedNotes(this.documents, ctx.opened.run.id);
    const answers = await readAnswers(this.planChat, key, this.name);
    const sections = [
      ...withHandoff(
        withReturnNotes(
          [
            { heading: 'Plan', body: plan },
            { heading: 'Implementation', body: renderImplementation(pass.implementation) },
          ],
          returned,
        ),
        await ctx.reread(ARTIFACTS.handoff),
      ),
      ...(answers.length > 0 ? [answerSection(answers)] : []),
    ];
    const branch = await this.runNames.branchOf(ctx.opened.run, names);
    const heads = await stepHeads(mounts, branch);
    const { runtime } = this.profile(this.config.env, ctx.opened.run);
    const continued = await resumableChat(this.door.agentSteps, root(this.config), key, 'implement-improve', runtime);
    const subtask = isSubtask(ctx.opened.run);
    const ask = implementImproveAsk(returned, subtask);
    const design = await designRulesOf(mounts);
    const { instructionsFor, full } = fullPromptBuilder(
      'implement-improve',
      input.requirements,
      names,
      sections,
      mounts,
      ask,
      design,
    );
    const received = receivedOf(continued);
    const followUp =
      answers.length > 0
        ? answerFollowUp(answers, resultTextFor(ask, received))
        : implementImproveFollowUp(returned, received, subtask);
    const added = await ctx.reread(ARTIFACTS.addedRepos);
    const files = await plannedFiles(this.documents, key);
    const place = {
      run: ctx.opened.run,
      key,
      step: this.name,
      mounts,
      runtime,
      samples: ctx.samples,
      peaks: ctx.peaks,
      files,
    };
    const { prompt, project, allowHosts, manifestHosts, executionRules, services, servicesWorktree } =
      await agentWorkplace(this.environments, place, withAddedRepos(continued?.chatId ? followUp : full, added));
    const exchange = new StarterExchange(this.planChat, this.clock);
    const facts = await this.exchangeFacts(ctx.opened.run);
    const beside = {
      services: this.environments.services,
      sandbox: this.sandbox,
      live: this.live,
      startWaits: this.startWaits,
    };
    const agentResult = await withStepServices(
      beside,
      ctx,
      { step: this.name, runtime, workplace: { services, servicesWorktree, heads } },
      (inner) =>
        inner.launch({
          prompt,
          mounts,
          allowHosts,
          manifestHosts,
          project,
          projectFor: projectFor(this.environments, place),
          briefFor: () => withEnvironment(withAddedRepos(full, added), executionRules),
          instructionsFor,
          result: ask.definition,
          briefing: { continued: continued !== null },
          check: (value) => exchange.check(ctx.opened.run, value as ImplementationImproveResult, facts, this.name),
          freshPrompt: continued?.chatId ? withEnvironment(withAddedRepos(full, added), executionRules) : undefined,
        }),
    );
    await assertUncommitted(writtenMounts(mounts), branch, heads);
    await takeAnswers(this.planChat, key, answers);
    const value = agentResult.resultValue as ImplementationImproveResult;
    const asks = await this.exchangeOf(ctx, exchange, value, answers);
    if (asks.wait) {
      return asks.wait;
    }
    return this.concluded(input, ctx, { value, pass, current, mounts, assumed: asks.assumed });
  }

  private async exchangeOf(
    ctx: ModelStepContext,
    exchange: StarterExchange,
    value: ImplementationImproveResult,
    answers: PlanChatEntry[],
  ): ReturnType<StarterExchange['act']> {
    return exchange.act(ctx, value, {
      step: this.name,
      route: 'chat',
      outputs: [],
      // A visit that carries the planner's answers to its own question decides the rest itself: a new choice is an assumption.
      mayAsk:
        answers.length === 0 &&
        (await mayAsk(ctx.opened.run, this.planChat, {
          root: root(this.config),
          env: this.config.env,
          steps: this.door.agentSteps,
        })),
    });
  }

  private async concluded(
    input: StepInput<typeof INPUTS>,
    ctx: ModelStepContext,
    done: {
      value: ImplementationImproveResult;
      pass: NonNullable<Awaited<ReturnType<typeof firstPass>>>;
      current: Awaited<ReturnType<typeof currentPlan>>;
      mounts: SandboxMount[];
      assumed: string[];
    },
  ): Promise<StepResult> {
    const { value, pass, current } = done;
    const repos = writtenMounts(done.mounts);
    // An empty implementation means this pass left the first pass as it was.
    const items = value.implementation?.length ? value.implementation : pass.implementation;
    const body = renderImplementation(items);
    // The checklist in force goes with both results, so `currentPlan` keeps a correction an earlier result made.
    const inForce = value.plan?.length ? value.plan : current?.items;
    const corrected = correctedPlan(input.requirements, value.plan, current?.items ?? []);
    const reasons = renderSummary(value.summary, ['checked the first pass']);
    const why = corrected ? `${reasons.trimEnd()}\n${corrected.handoff}` : reasons;
    const handoffBody = withAssumptions(value.cause?.length ? `${renderCause(value.cause)}${why}` : why, done.assumed);
    const written = await this.gitRules.write(
      repos,
      value.gitRules,
      await this.runNames.learnedRules(ctx.opened.run),
      ctx.opened.run.baseTips,
    );
    const status = await worktreeStatus(repos);
    const line = `${ctx.opened.startedAt} implement-improve done\n${body.trimEnd()}\n${status}`;
    return {
      route: { to: 'next' },
      summary: line,
      outputs: [
        { artifact: ARTIFACTS.implementation, value: body },
        {
          artifact: ARTIFACTS.implementationResult,
          value: { implementation: items, summary: value.summary, plan: inForce },
        },
        { artifact: ARTIFACTS.implementationImproveResult, value: { ...value, plan: inForce } },
        ...gitRulesNoteOutputs(written.note),
        ...learnedRulesOutputs(written.learned),
      ],
      handoff: handoffBody,
      visit: corrected ? { documents: [textDocument(ARTIFACTS.requirements.kind, corrected.requirements)] } : undefined,
    };
  }
}
