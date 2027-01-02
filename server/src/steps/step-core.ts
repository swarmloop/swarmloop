import type { AppConfig, SwarmloopEnv } from '../config/env/env';
import type { DocumentRepository } from '../history/documents/document.repository';
import type { FlowRepository } from '../history/documents/flow.repository';
import { root } from '../history/files/run-paths';
import { storedState } from '../history/run-state';
import type { RunRepository } from '../history/runs/run.repository';
import type { VisitRepository } from '../history/visits/visit.repository';
import type { VisitDraft } from '../history/visits/visit';
import { sampleSelf } from '../history/visits/visit';
import type { Clock } from '../core/clock';
import type { PipelineResult, StepOptions } from '../core/errors/pipeline-result';
import { visitStatus } from '../core/errors/pipeline-result';
import type { StepName } from '../contract/steps/steps';
import type { AttemptFacts } from '../contract/steps/step-events';
import type { LimitState } from '../contract/states/run-state';
import { holdStepEvent, recordStepEvent, runActivity, runInStepScope } from '../core/output/step-event-scope';
import { haltReason } from '../core/errors/halted-runs';
import { haltSignal } from '../core/runtime/halt-scope';
import { StepStopped } from '../agent/run/step-stopped';
import type { RunEntity } from '../history/entities';
import type { OpenedStep } from '../steps/step-run';
import { closeStep, openStep, preparedMs } from '../steps/step-run';
import { reportFailure } from './shared/visits/step-failure';
import { errorEnd } from './step-error-end';
import { recordHandoff, returnDocuments } from './shared/visits/handoff';
import { recordEnd, stepEventSink, stepEventsSink } from './shared/visits/step-event-recording';
import type { Artifact } from './contract/artifact';
import { InputReader } from './contract/input-reader';
import type { AgentProfile, Issue, StepCapabilities, StepDescriptor, StepFailure } from './contract/step-contract';
import type { Step } from './step';
import type { StepSnapshot } from './step';
import type { RunSettings } from '../history/accounts/run-settings';
import type { StepKernel } from './step-kernel';
import { gateCounts } from './shared/visits/gate';

export interface StepEnd {
  outcome: 'ok' | 'failed' | 'stopped' | 'waiting';
  exitCode: number;
  line: string;
  status?: string;
  moveTo?: StepName;
  /** Body of this step's handoff section. Recorded inside the close, so a failure there is not a failed visit. */
  handoff?: string;
  /** The code of a wait (a row of WAITS) or of a failure that names one. */
  code?: string;
  /** The usage limit a run waits for, with `code` `RUNTIME_LIMIT`. */
  limit?: LimitState;
  /** When the next automatic try happens, with `code` `HOST_UNAVAILABLE` or `DOCKER_UNAVAILABLE`. */
  retryAt?: string;
  /** The problems this end sends back. They are recorded as events only. */
  issues?: Issue[];
  /** What the attempt did, for the event that ends it. */
  facts?: AttemptFacts;
  visit?: Partial<VisitDraft>;
  /** The run ends with no merge request to watch. */
  noMergeRequest?: true;
}

export interface StepContext {
  opened: OpenedStep;
  options: StepOptions;
  clock: Clock;
  /** The latest stored value of a kind, read through the input reader. Null when nothing is stored. */
  reread<T>(artifact: Artifact<T>): Promise<T | null>;
  /** Stores a document outside the visit, such as progress a later pass resumes from. */
  write<T>(artifact: Artifact<T>, value: T): Promise<void>;
  /** True when the gate `artifact` was stamped for the generation of this run and for `fingerprint`. */
  gate(artifact: Artifact<unknown>, fingerprint: string): Promise<boolean>;
  end(input: StepEnd): Promise<PipelineResult>;
  /** Runs `fn` as a named activity of the attempt. The commands inside it are shown under `title`, with `result` as its outcome. */
  activity<T>(title: string, fn: () => Promise<T>, result?: (value: T) => string): Promise<T>;
}

/** Thrown by a body that has left the visit open, to return its own result without closing it. */
export class VisitLeftOpen extends Error {
  constructor(readonly result: PipelineResult) {
    super(result.message);
  }
}

/** What every step shares: the kernel services, and opening and closing a visit. */
export abstract class StepCore implements Step {
  abstract readonly name: StepName;
  readonly usesModel: boolean = false;
  readonly capabilities: StepCapabilities = {};
  protected readonly reader: InputReader;
  /** Whether the events of an attempt are recorded. A step on the declared contract records them. */
  protected readonly recordsEvents: boolean = false;

  constructor(protected readonly kernel: StepKernel) {
    this.reader = new InputReader(kernel.documents);
  }

  protected get runs(): RunRepository {
    return this.kernel.runs;
  }

  protected get documents(): DocumentRepository {
    return this.kernel.documents;
  }

  protected get visits(): VisitRepository {
    return this.kernel.visits;
  }

  protected get flows(): FlowRepository {
    return this.kernel.flows;
  }

  protected get clock(): Clock {
    return this.kernel.clock;
  }

  protected get runSettings(): RunSettings {
    return this.kernel.runSettings;
  }

  protected get config(): AppConfig {
    return this.kernel.config;
  }

  describe(_env: SwarmloopEnv): StepDescriptor {
    return {
      name: this.name,
      kind: this.usesModel ? 'agent' : 'server',
      inputs: [],
      outputs: [],
      capabilities: this.capabilities,
    };
  }

  abstract missingInput(key: string, options?: StepOptions): Promise<string | null>;

  abstract execute(key: string, options?: StepOptions, snapshot?: StepSnapshot): Promise<PipelineResult>;

  /** The agent profile of a step that runs a model, for the events of its attempts. */
  protected agentProfile(): AgentProfile | null {
    return null;
  }

  /** Opens the step, runs its body, and closes the visit. A throw closes it as failed. */
  protected async perform(
    key: string,
    body: (ctx: StepContext) => Promise<PipelineResult>,
    snapshot?: StepSnapshot,
    options: StepOptions = {},
  ): Promise<PipelineResult> {
    const opened = await openStep(this.runs, this.visits, this.clock, key, this.name, options.runner);
    await options.opened?.();
    return this.recordsEvents
      ? this.inEventScope(opened, () => this.attempt(opened, key, body, snapshot, options))
      : this.attempt(opened, key, body, snapshot, options);
  }

  /** Runs `attempt` inside the scope that the events of this attempt are recorded in. */
  private async inEventScope(opened: OpenedStep, attempt: () => Promise<PipelineResult>): Promise<PipelineResult> {
    const log = this.kernel.stepEvents;
    return runInStepScope(
      {
        runId: opened.run.id,
        attemptId: opened.attemptId,
        step: this.name,
        root: root(this.config),
        clock: this.clock,
        sink: stepEventSink(log),
        sinkAll: stepEventsSink(log),
      },
      () => {
        holdStepEvent({
          kind: 'attempt.started',
          stepKind: this.usesModel ? 'agent' : 'server',
          agent: this.agentProfile(),
        });
        return attempt();
      },
    );
  }

  private async attempt(
    opened: OpenedStep,
    key: string,
    body: (ctx: StepContext) => Promise<PipelineResult>,
    snapshot: StepSnapshot | undefined,
    options: StepOptions,
  ): Promise<PipelineResult> {
    let closed = false;
    const ctx: StepContext = {
      opened,
      options,
      clock: this.clock,
      reread: (artifact) => this.reader.reread(key, artifact),
      write: (artifact, value) => this.store(opened.run, artifact, value),
      gate: (artifact, fingerprint) => gateCounts(this.documents, opened.run, artifact.kind, fingerprint),
      activity: runActivity,
      end: (input) => {
        closed = true;
        return this.close(opened, input, snapshot);
      },
    };
    try {
      return await body(ctx);
    } catch (error) {
      if (error instanceof VisitLeftOpen) {
        if (!closed) {
          recordStepEvent({
            kind: 'attempt.interrupted',
            route: `exit ${error.result.exitCode}`,
            summary: error.result.message,
          });
        }
        return error.result;
      }
      if (closed) {
        throw error;
      }
      // A wrapper may have turned the halt's abort into its own error: the halt is what ended the step.
      const halt = haltSignal();
      const failure = halt?.aborted && !(error instanceof StepStopped) ? haltReason(halt) : error;
      const ending = errorEnd(failure, opened.startedAt, this.clock, this.config.env);
      if (ending) {
        return ctx.end(ending);
      }
      return ctx.end({
        outcome: 'failed',
        exitCode: 1,
        line: `${opened.startedAt} ${this.failureText(failure)}`,
        visit: await this.failureVisit(opened),
      });
    }
  }

  /** Stores a document of the run outside any visit. */
  protected store<T>(run: RunEntity, artifact: Artifact<T>, value: T): Promise<void> {
    return this.documents.putDocument(run, artifact.kind, artifact.format(value));
  }

  /** Describes and logs a failure. A step overrides it to name a better cause. */
  protected failureOf(error: unknown): StepFailure {
    return reportFailure(this.name, error);
  }

  protected failureText(error: unknown): string {
    return this.failureOf(error).message;
  }

  /** Merged into the visit of a failed run. A step overrides it to keep the failed visit it has always recorded. */
  protected failureVisit(_opened: OpenedStep): Partial<VisitDraft> | Promise<Partial<VisitDraft>> {
    return {};
  }

  private async close(opened: OpenedStep, input: StepEnd, snapshot?: StepSnapshot): Promise<PipelineResult> {
    const finishedAt = this.clock.iso();
    const visit: VisitDraft = {
      step: this.name,
      model: null,
      mode: null,
      startedAt: opened.startedAt,
      finishedAt,
      durationMs: this.clock.now() - opened.started,
      status: input.status ?? visitStatus(input.outcome),
      exitCode: input.exitCode,
      killReason: null,
      tokensIn: 0,
      tokensOut: 0,
      usd: 0,
      samples: [sampleSelf(finishedAt)],
      document: null,
      resumed: false,
      preparedMs: preparedMs(opened.stats, opened.startedAt),
      ...input.visit,
    };
    if (input.handoff !== undefined) {
      const handoff = await recordHandoff(this.documents, opened.run.key, this.name, input.handoff);
      visit.documents = [...(visit.documents ?? []), handoff];
    }
    if (input.issues && input.issues.length > 0) {
      visit.documents = returnDocuments(visit.documents ?? [], input.issues);
    }
    const result = await closeStep({
      runs: this.runs,
      visits: this.visits,
      flows: this.flows,
      root: root(this.config),
      clock: this.clock,
      run: opened.run,
      stats: opened.stats,
      attemptId: opened.attemptId,
      previousStep: opened.previousStep,
      previousStatus: opened.previousStatus,
      previousReason: opened.prior ? storedState(opened.prior).reason : null,
      halt: this.kernel.haltedRuns?.haltOf(opened.run.key),
      step: this.name,
      outcome: input.outcome,
      exitCode: input.exitCode,
      line: input.line,
      moveTo: input.moveTo,
      code: input.code,
      limit: input.limit,
      retryAt: input.retryAt,
      noMergeRequest: input.noMergeRequest,
      visit,
    });
    await recordEnd(this.documents, this.kernel.stepEvents, {
      runId: opened.run.id,
      step: this.name,
      attemptId: opened.attemptId,
      outcome: input.outcome,
      moveTo: input.moveTo,
      line: input.line,
      issues: input.issues ?? [],
      stored: visit.documents ?? [],
      target: input.moveTo ?? (input.outcome === 'ok' ? (opened.run.currentStep as StepName) : null),
      facts: input.facts,
    });
    await snapshot?.(opened.run, this.name);
    return result;
  }
}
