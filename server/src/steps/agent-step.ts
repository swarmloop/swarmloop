import { join } from 'path';
import type { SwarmloopEnv } from '../config/env/env';
import { root } from '../history/files/run-paths';
import { resumableChat } from '../agent/run/session';
import type { RunEntity } from '../history/entities';
import { effortFields } from '../contract/steps/effort';
import type { SampleDraft, VisitDraft } from '../history/visits/visit';
import { WorkPeaks } from '../history/visits/work-peaks';
import type { AgentRunResult } from '../agent/run/runner';
import { visitStatus } from '../core/errors/pipeline-result';
import type { StepOptions } from '../core/errors/pipeline-result';
import type { OpenedStep } from '../steps/step-run';
import type { SandboxService } from '../sandbox/sandbox.service';
import type { RuntimeLimit } from '../core/errors/swarmloop-error';
import { GitAuthError, isUsageLimit, SwarmloopError } from '../core/errors/swarmloop-error';
import type { StepKernel } from './step-kernel';
import { BaseStep } from './base-step';
import type { StepContext } from './step-core';
import { outputDrafts } from './contract/output-writer';
import { routeToEnd } from './contract/route';
import type { AgentProfile, InputSpec, StepDescriptor, StepInput, StepResult } from './contract/step-contract';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { waitingEnd } from './step-error-end';
import { agentFailure, combineAgentResults, refusedWrite, withRefusal } from './shared/agent-start/agent-result';
import type { AgentDoor } from './shared/agent-start/agent-door';
import { StartRefused, refusedRoute } from './shared/agent-start/start-refused';
import { limitRoute } from './shared/limits/limit-failover';
import { HOST_VISIT, isModelOutage } from './shared/limits/model-host-unavailable';
import { recordHandoff } from './shared/visits/handoff';
import { modelVisit } from './shared/prompts/model-visit';
import { StarterBriefing } from './shared/starters/starter-briefing';
import { readExchangeFacts, type ExchangeFacts } from './shared/starters/exchange-facts';
import type { StepName } from '../contract/steps/steps';
import { artifact, firstLine } from './contract/artifact';
import type { Artifact } from './contract/artifact';
import { ARTIFACTS, INSTRUCTIONS } from './contract/artifacts';
import { ResultInvalid } from './shared/questions/answer-errors';
import type { ModelStepContext } from './model-step-context';
import { answerErrorsDocument } from './shared/questions/stored-answer-errors';
import type { LaunchResult } from './shared/visits/result-exchange';

export type { ModelStepContext } from './model-step-context';

/** The requirements, which no agent step starts without. Every agent step declares it first. */
export const REQUIREMENTS_INPUT = { artifact: ARTIFACTS.requirements, need: 'run' } as const;

/** A kind the step loads itself, at the point it needs it. */
export function lateInput<T>(artifact: Artifact<T>): { artifact: Artifact<T>; need: 'optional'; late: true } {
  return { artifact, need: 'optional', late: true } as const;
}

/** The instructions a person gave this step. */
export function instructionsInput(step: StepName): { artifact: Artifact; need: 'optional'; late: true } {
  return lateInput(
    artifact(INSTRUCTIONS.of(step), { writers: [], readers: [step], external: true, summarize: firstLine }),
  );
}

/** Per-run state of one model step. It lives in one run call, not on the service, which is a singleton. */
interface ModelRun {
  key: string;
  opened: OpenedStep;
  options: StepOptions;
  profile: AgentProfile;
  auto?: boolean;
  /** The errors of the answer the step's last visit failed on, told to the agent on the first launch. */
  answerErrors?: string[];
  workspace: string;
  /** The rows of the call log that the visit's launches wrote, in order. */
  callIds: number[];
  agentResult: AgentRunResult | null;
  launched: AgentRunResult[];
  /** Samples of containers the step started besides the agent's, such as a project setup. */
  samples: SampleDraft[];
  /** The peaks of those containers by their kept keys. */
  peaks: WorkPeaks;
  /** The last refused write in any launch. Plan and ask keep going past it, so a parse error can name it. */
  refusal: string | null;
  /** The error launch threw for a kill or a bad exit. Its message already names the cause, so no refusal is added. */
  launchError: SwarmloopError | null;
}

export abstract class AgentStep<S extends InputSpec = InputSpec> extends BaseStep<S> {
  override readonly usesModel = true;

  constructor(
    kernel: StepKernel,
    protected readonly sandbox: SandboxService,
    protected readonly door: AgentDoor,
  ) {
    super(kernel);
  }

  private readonly briefing = new StarterBriefing(this.runs, this.documents);

  /** The briefing records being written end before the server stops, and a later record is refused. */
  async onModuleDestroy(): Promise<void> {
    await this.briefing.close();
  }

  /** The run above this one, or null when it has none. */
  protected async parentRun(run: RunEntity): Promise<RunEntity | null> {
    const parentId = run.parentRunId;
    return typeof parentId === 'number' ? this.runs.findById(parentId) : null;
  }

  /** The newest body of a kind in the parent of a subtask, or null when the run has no parent or the parent has none. */
  protected async parentDocument(run: RunEntity, kind: string): Promise<string | null> {
    const parent = await this.parentRun(run);
    return parent ? this.documents.latestBody(parent.key, kind) : null;
  }

  /** What the starter exchange checks a result against, read once for a launch. */
  protected async exchangeFacts(run: RunEntity): Promise<ExchangeFacts> {
    return readExchangeFacts(this.documents, run, await this.parentRun(run));
  }

  /** The runtime, model, mode, time limit and session policy of this step, known before it runs. */
  protected abstract profile(env: SwarmloopEnv, run?: RunEntity | null): AgentProfile;

  /**
   * The model body. Its documents are `outputs`, then the `handoff`, then the ones in `visit.documents`;
   * the agent log is appended after them.
   */
  protected abstract produce(input: StepInput<S>, ctx: ModelStepContext, options: StepOptions): Promise<StepResult>;

  protected override agentProfile(): AgentProfile {
    return this.profile(this.config.env);
  }

  protected override ready(): Promise<void> {
    return this.sandbox.assertReady(this.profile(this.config.env).runtime);
  }

  override describe(env: SwarmloopEnv): StepDescriptor {
    return { ...super.describe(env), agent: this.profile(env) };
  }

  protected async work(input: StepInput<S>, stepCtx: StepContext): Promise<StepResult> {
    const env = this.config.env;
    const { opened, options } = stepCtx;
    // The reader only rejects an absent document. A blank one is as unusable as none.
    if (!(input as { requirements: string }).requirements) {
      throw new SwarmloopError('requirements is missing');
    }
    const run: ModelRun = {
      key: opened.run.key,
      opened,
      options,
      profile: this.profile(env, opened.run),
      auto: options.auto,
      answerErrors: options.answerErrors,
      workspace: join(root(this.config), 'worktrees', opened.run.key),
      callIds: [],
      agentResult: null,
      launched: [],
      samples: [],
      peaks: new WorkPeaks(),
      refusal: null,
      launchError: null,
    };
    const ctx: ModelStepContext = {
      opened,
      workspace: run.workspace,
      samples: run.samples,
      peaks: run.peaks,
      reread: (artifact) => stepCtx.reread(artifact),
      write: (artifact, value) => stepCtx.write(artifact, value),
      activity: (title, fn, result) => stepCtx.activity(title, fn, result),
      launch: (launch) => this.launch(run, launch),
    };
    try {
      return await this.finish(run, await this.produce(input, ctx, options));
    } catch (error) {
      if (isUsageLimit(error)) {
        return this.limited(run, error);
      }
      if (error instanceof StartRefused) {
        return this.refused(run, error);
      }
      if (error instanceof GitAuthError) {
        return {
          route: { to: 'wait', reason: error.message, code: error.code },
          summary: `${run.opened.startedAt} ${error.message}`,
          outputs: [],
          visit: this.modelVisitOf(run, 'waiting', 0),
        };
      }
      const waiting = waitingEnd(error, this.clock, this.config.env);
      if (waiting) {
        return {
          route: { to: 'wait', reason: waiting.message, code: waiting.code, retryAt: waiting.retryAt },
          summary: `${run.opened.startedAt} ${waiting.message}`,
          outputs: [],
          visit: isModelOutage(error)
            ? { ...this.modelVisitOf(run, HOST_VISIT.status, 0), killReason: HOST_VISIT.killReason }
            : this.modelVisitOf(run, 'waiting', 0),
        };
      }
      const refusal = error === run.launchError ? null : run.refusal;
      const failure = this.failureOf(error);
      return {
        route: { to: 'fail', error: failure },
        summary: `${opened.startedAt} ${withRefusal(failure.message, refusal)}`,
        outputs: [],
        visit: this.modelVisitOf(
          run,
          'failed',
          1,
          failure.answerErrors && [answerErrorsDocument(failure.answerErrors)],
        ),
      };
    }
  }

  /** Every agent of the role is limited: the step waits, and the run goes on by itself when one is free again. */
  private limited(run: ModelRun, error: RuntimeLimit): StepResult {
    return {
      route: limitRoute(error),
      summary: `${run.opened.startedAt} ${error.message}`,
      outputs: [],
      visit: this.modelVisitOf(run, 'waiting', 0),
    };
  }

  /** The door refused the start: the step blocks on a limit and waits on the same input, as a refused hop does. */
  private refused(run: ModelRun, error: StartRefused): StepResult {
    return {
      route: refusedRoute(error),
      summary: `${run.opened.startedAt} ${error.message}`,
      outputs: [],
      visit: this.modelVisitOf(run, 'waiting', 0),
    };
  }

  /** Before `work` ran, the visit still names the model and mode, with no samples. */
  protected override failureVisit(opened: OpenedStep): Partial<VisitDraft> {
    const { mode, runtime, model, effort, effortNote } = this.profile(this.config.env, opened.run);
    return modelVisit({
      opened,
      now: this.clock.now(),
      step: this.name,
      mode,
      runtime,
      model,
      ...effortFields({ effort, effortNote }),
      agent: null,
      status: 'failed',
      exitCode: 1,
    });
  }

  /** Builds the model visit of a finished body, with its documents in order. The base step then closes it. */
  private async finish(run: ModelRun, result: StepResult): Promise<StepResult> {
    const { outcome, exitCode } = routeToEnd(result.route, result.exitCode);
    const documents = outputDrafts(this.name, this.outputs, result.outputs);
    if (result.handoff !== undefined) {
      documents.push(await recordHandoff(this.documents, run.key, this.name, result.handoff));
    }
    documents.push(...(result.visit?.documents ?? []));
    return {
      route: result.route,
      summary: result.summary,
      exitCode: result.exitCode,
      facts: result.facts,
      outputs: [],
      visit: this.modelVisitOf(run, visitStatus(outcome), exitCode, documents),
    };
  }

  private modelVisitOf(
    run: ModelRun,
    status: string,
    exitCode: number,
    documents?: NonNullable<VisitDraft['documents']>,
  ): VisitDraft {
    return modelVisit({
      opened: run.opened,
      now: this.clock.now(),
      step: this.name,
      mode: run.profile.mode,
      runtime: run.profile.runtime,
      model: run.profile.model,
      ...effortFields(run.profile),
      agent: run.agentResult,
      callIds: run.callIds,
      samples: run.samples,
      peaks: run.peaks,
      status,
      exitCode,
      documents,
    });
  }

  /** What a subtask's launch is told of its starter: the delta for a chat that goes on, the whole state for a new one. */
  private async briefed(
    run: ModelRun,
    launch: Parameters<ModelStepContext['launch']>[0],
  ): Promise<Awaited<ReturnType<StarterBriefing['prepare']>>> {
    if (!launch.briefing) return null;
    const chat =
      launch.resume === false
        ? null
        : await resumableChat(this.door.agentSteps, root(this.config), run.key, this.name, run.profile.runtime);
    return this.briefing.prepare(run.opened.run, this.name, chat?.chatId ?? null, launch.briefing);
  }

  private async launch(run: ModelRun, launch: Parameters<ModelStepContext['launch']>[0]): Promise<LaunchResult> {
    const instructions =
      launch.resume === false ? null : await this.documents.latestBody(run.key, INSTRUCTIONS.of(this.name));
    const briefed = await this.briefed(run, launch);
    const told = briefed?.told ?? '';
    const toldFull = briefed?.full ?? '';
    const withInstructions = (text: string): string =>
      instructions?.trim() ? `${text}\n\nLatest user instructions:\n${instructions}` : text;
    const prompt = withInstructions(`${launch.prompt}${told}`);
    const fullPrompt = (text: string): string => withInstructions(`${text}${toldFull}`);
    // Only the first launch of the visit is told: later launches of the step are other chats.
    const answerErrors = run.answerErrors;
    run.answerErrors = undefined;
    const result = await this.door
      .inVisit(
        { opened: run.opened, step: this.name, options: run.options },
        {
          root: root(this.config),
          run: run.opened.run,
          key: run.key,
          step: launch.label ? `${this.name}-${launch.label}` : this.name,
          liveStep: this.name,
          mode: run.profile.mode,
          tools: run.profile.tools,
          runtime: run.profile.runtime,
          model: run.profile.model,
          ...effortFields(run.profile),
          helpers: run.profile.helpers,
          timeLimitMs: run.profile.timeLimitMs,
          auto: run.auto,
          prompt,
          workspace: run.workspace,
          mounts: launch.mounts,
          allowHosts: launch.allowHosts,
          manifestHosts: launch.manifestHosts,
          resume: launch.resume,
          continuePrompt: launch.continuePrompt,
          freshPrompt: launch.freshPrompt === undefined ? undefined : fullPrompt(launch.freshPrompt),
          failover: true,
          brief: fullPrompt(launch.freshPrompt ?? launch.prompt),
          briefFor: launch.briefFor && ((runtime) => fullPrompt(launch.briefFor?.(runtime) ?? launch.prompt)),
          instructionsFor: launch.instructionsFor,
          result: launch.result,
          check: launch.check,
          call: launch.call,
          answerErrors,
          project: launch.project,
          projectFor: launch.projectFor,
          heldStart: launch.heldStart,
        },
      )
      .catch((error: unknown) => {
        if (error instanceof ResultInvalid) run.refusal = refusedWrite(error.output) ?? run.refusal;
        if (isModelOutage(error)) {
          run.callIds.push(...(error.result.callIds ?? []));
          run.launched.push(error.result);
          run.agentResult = combineAgentResults(run.launched);
        }
        throw error;
      });
    if (result.agent) {
      // The step goes on with the agent that took over, and its visit records that agent.
      const { effort: _effort, effortNote: _effortNote, ...profile } = run.profile;
      run.profile = { ...profile, ...result.agent };
    }
    run.callIds.push(...(result.callIds ?? []));
    run.launched.push(result);
    if (briefed && result.chatId) await this.briefing.remember(run.opened.run, result.chatId, briefed);
    run.agentResult = combineAgentResults(run.launched);
    run.refusal = refusedWrite(result.output) ?? run.refusal;
    const failed = agentFailure(result, this.name, run.profile.mode);
    if (failed) {
      run.launchError = new SwarmloopError(
        failed,
        result.killReason === 'loop' ? { code: ERROR_CODES.AGENT_LOOPING, category: 'model' } : undefined,
      );
      throw run.launchError;
    }
    if (result.backgroundKilled) {
      run.launchError = new SwarmloopError(
        `${this.name} failed: the agent ended its turn with background work still running`,
        { code: ERROR_CODES.AGENT_ENDED_EARLY, category: 'model' },
      );
      throw run.launchError;
    }
    return result;
  }
}
