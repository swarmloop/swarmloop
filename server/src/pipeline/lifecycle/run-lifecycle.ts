import type { OnApplicationBootstrap } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { existsSync, statSync } from 'fs';
import type { AppConfig } from '../../config/env/env';
import type { BacklogRepository } from '../../history/backlog/backlog.repository';
import { handBackStart, isUnclaimedStart } from '../../history/backlog/task-rows';
import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import type { LastPassFailure } from '../../contract/views/run-summary';
import type { VisitRepository } from '../../history/visits/visit.repository';
import type { SandboxService } from '../../sandbox/sandbox.service';
import type { Clock } from '../../core/clock';
import type { RequirementsStep } from '../../steps/requirements/requirements.step';
import type { StepRegistry } from '../../steps/step.registry';
import type { RunStop } from '../../agent/run/stop';
import type { PlaceKeeper } from '../places/place-keeper';
import type { PipelineResult, StepOptions } from '../../core/errors/pipeline-result';
import { assertKey, busyResult, isStep } from '../../core/errors/pipeline-result';
import { writeRunState } from '../../history/run-state';
import { reportFailure } from '../../steps/shared/visits/step-failure';
import { backgroundWork } from '../../core/runtime/background-work';
import { flagError } from '../commands/flag-error';
import { STOP_CLEANUP } from '../commands/stopped-cleanup';
import { closeStopped, stepElapsed, stopReaches, stoppedReason } from '../commands/stop-close';
import type { Reconciler } from '../reconciler/reconciler';
import type { RunDriver } from './driving/run-driver';
import type { StartGate } from '../commands/start-gate';
import type { RunInstructions } from './run-instructions';
import type { StepName } from '../../contract/steps/steps';
import { STEPS } from '../../contract/steps/steps';

export class RunLifecycle implements OnApplicationBootstrap {
  private readonly logger = new Logger('PipelineService');
  private readonly inflight = new Set<string>();
  private readonly work = backgroundWork.owner('RunLifecycle');
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly registry: StepRegistry,
    private readonly config: AppConfig,
    private readonly visits: VisitRepository,
    private readonly runStop: RunStop,
    private readonly clock: Clock,
    private readonly sandbox: SandboxService,
    private readonly requirements: RequirementsStep,
    private readonly driver: RunDriver,
    private readonly instructions: RunInstructions,
    private readonly reconciler: Reconciler,
    private readonly gate: StartGate,
    private readonly backlogs: BacklogRepository,
    private readonly keeper: PlaceKeeper,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.reconciler.start((key) => this.inflight.has(key));
  }

  async startDetached(key: string, options: StepOptions = {}, only?: StepName): Promise<PipelineResult> {
    if (this.inflight.has(key)) return busyResult(key);
    this.inflight.add(key);
    let started = false;
    try {
      // A refusal leaves the run to the one that owns it: nothing is handed back.
      const refused = await this.refusal(key);
      if (refused) return refused;
      const prepared = await this.prepareDetached(key, options, only);
      if ('exitCode' in prepared) {
        await this.handBack(key, false);
        return prepared;
      }
      const { step } = prepared;
      started = true;
      this.runStop.clear(key);
      void this.work.track(
        this.driver
          .drive(step, key, options)
          .then(
            async (result) => {
              await this.handBack(key, result.exitCode === 0);
              await this.writePassFailure(key, null);
            },
            async (error: unknown) => {
              // A failed lookup must not hide the crash: it is reported below with the key as the step.
              const run = await this.runs.findRun(key).catch(() => null);
              await this.handBack(key, false, run);
              const failure = reportFailure(run?.currentStep ?? key, error);
              if (run?.status === 'running' && run.ownerPid === process.pid) {
                const now = this.clock.iso();
                writeRunState(run, { status: 'failed', ownerPid: null, at: now });
                await this.visits.finalize(run.activeAttempt, run, {
                  step: run.currentStep,
                  model: null,
                  mode: null,
                  startedAt: run.stepStartedAt ?? now,
                  finishedAt: now,
                  durationMs: stepElapsed(run.stepStartedAt, this.clock.now()),
                  status: 'failed',
                  exitCode: 1,
                  killReason: null,
                  tokensIn: 0,
                  tokensOut: 0,
                  usd: 0,
                  samples: [],
                  document: null,
                  documents: [{ kind: 'error', fileName: '', body: `${failure.message}\n` }],
                  resumed: false,
                });
              } else if (run && run.status !== 'running') {
                await this.writePassFailure(key, {
                  message: failure.message,
                  errorId: failure.errorId,
                  since: this.clock.iso(),
                });
              }
            },
          )
          .catch((error: unknown) => {
            this.logger.error(`${key} drive failed: ${error instanceof Error ? error.message : String(error)}`);
          })
          .finally(() => this.release(key)),
      );
      return { exitCode: 0, message: `${key} started` };
    } finally {
      if (!started) this.release(key);
    }
  }

  /**
   * A start that ends without its claim gives its place back, and the backlog's pass, or the epic of a part, is woken at
   * once when the start did not fail (`wake`); a failed start is tried again on the next tick, with its reason. The row is read first
   * (`seen` when the caller has it), so a run that claimed long ago costs one read and nothing else. A failed write
   * is logged, never a drive failure.
   */
  private async handBack(key: string, wake: boolean, seen?: RunEntity | null): Promise<void> {
    try {
      const run = seen === undefined ? await this.runs.findRun(key) : seen;
      if (!run || !isUnclaimedStart(run)) return;
      const handed = await handBackStart(
        (k, apply) => this.runs.change(k, apply),
        (k, change) => this.backlogs.noting(k, change),
        key,
      );
      if (handed && wake) this.keeper.backlogWake();
      if (wake && run.parentRunId !== null)
        await this.reconciler.wakeEpicOf(run, `unclaimed-${key}-${this.clock.iso()}`);
    } catch (error) {
      this.logger.error(
        `${key} could not go back to its wait: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Records the failure of the last pass, or clears it with null; a failed write is logged, never a drive failure. */
  private async writePassFailure(key: string, failure: LastPassFailure | null): Promise<void> {
    await this.runs.recordPassFailure(key, failure).catch((error: unknown) => {
      this.logger.error(
        `${key} could not ${failure ? 'record' : 'clear'} its failed pass: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /** The result of a start refused at once: a key that is no key, or a run another drive holds. */
  private async refusal(key: string): Promise<PipelineResult | null> {
    const invalid = this.keyError(key);
    if (invalid) return invalid;
    return (await this.busy(key, true)) ? busyResult(key) : null;
  }

  private async prepareDetached(
    key: string,
    options: StepOptions,
    only?: StepName,
  ): Promise<{ step: StepName } | PipelineResult> {
    const existing = await this.runs.findRun(key);
    if (!only && existing?.status === 'done') return { exitCode: 0, message: `${key} is done` };
    const step = only ?? existing?.currentStep ?? STEPS[0];
    const validated = await this.validateDetachedStep(key, step, options, existing?.prompt);
    return typeof validated === 'string' ? { step: validated } : validated;
  }

  private async validateDetachedStep(
    key: string,
    step: string,
    options: StepOptions,
    existingPrompt: string | null | undefined,
  ): Promise<StepName | PipelineResult> {
    if (!isStep(step) || step === 'done') return { exitCode: 1, message: `${step} is unknown` };
    const target = this.registry.get(step);
    const flagged = flagError(target, options);
    if (flagged) return { exitCode: 1, message: flagged };
    const pathError = targetError(options.path);
    if (pathError) return { exitCode: 1, message: pathError };
    const missing = await this.driver.missingInput(step, key, options);
    if (missing) return { exitCode: 1, message: `${missing} is missing` };
    if (
      target?.capabilities.prompt &&
      options.prompt === undefined &&
      options.promptFile === undefined &&
      !existingPrompt
    ) {
      return { exitCode: 1, message: 'prompt is missing' };
    }
    if (options.projects?.length && target?.capabilities.projects)
      await this.instructions.pinProjects(key, options.projects);
    return step;
  }

  async stop(key: string, by?: string): Promise<PipelineResult> {
    const invalid = this.keyError(key);
    if (invalid) {
      return invalid;
    }
    const run = await this.runs.findRun(key);
    if (!run) {
      return { exitCode: 1, message: `${key} is missing` };
    }
    if (await this.waitsUnheld(run)) {
      await this.releaseStopped(run, by);
      return { exitCode: 0, message: `${key} stopped` };
    }
    if (!this.inflight.has(key) && run.status !== 'running' && !this.runStop.halted(key)) {
      return { exitCode: 0, message: `${key} is stopped` };
    }
    const stopped = await this.stopRunning(key, run, by);
    if (stopped) {
      return stopped;
    }
    // The driver has left and no labeled container is listed. A step that closed into a wait is stopped too; a step
    // that closed on its own as done stays as it ended.
    const fresh = await this.runs.findRun(key);
    if (fresh?.status === 'running' || fresh?.status === 'failed' || fresh?.status === 'waiting') {
      await this.runs.release(fresh, {
        status: 'stopped',
        reason: stoppedReason(by),
        stepStartedAt: null,
      });
    }
    this.runStop.clear(key);
    return { exitCode: 0, message: `${key} stopped` };
  }

  /**
   * A run in any wait (an outside service, main, another task or its parts, a planner, a person) is stopped for good:
   * no wake, CI answer, main reading or merged dependency starts it, only a person's Resume does.
   */
  private async waitsUnheld(run: RunEntity): Promise<boolean> {
    return !this.inflight.has(run.key) && run.status === 'waiting' && (await stopReaches(run, this.visits));
  }

  private async releaseStopped(run: RunEntity, by?: string): Promise<void> {
    await this.runs.release(run, {
      status: 'stopped',
      reason: stoppedReason(by),
      stepStartedAt: null,
    });
  }

  claimed(key: string): boolean {
    return this.inflight.has(key);
  }

  private release(key: string): void {
    this.inflight.delete(key);
    // The run list shows a held run as running: when the hold ends, what the row says shows again.
    this.runs.notify(key);
  }

  async stopRunning(key: string, run: RunEntity, by?: string): Promise<PipelineResult | null> {
    if (!this.inflight.has(key) && run.status !== 'running' && !this.runStop.halted(key)) {
      return null;
    }
    this.runStop.halt(key);
    const first = await this.stopContainers(key, run);
    const idle = await this.untilIdle(key);
    // The driver may have started a container before it saw the intent: list again now that it has left.
    const silent = first === 'unknown' || (idle && (await this.stopContainers(key, run)) === 'unknown');
    if (idle && !silent) return null;
    return this.closeUnconfirmed(key, run, silent, by);
  }

  private stopContainers(key: string, run: RunEntity): Promise<'gone' | 'unknown'> {
    return this.sandbox.stopRun(key, run.currentStep, this.config.env.STOP_GRACE_S);
  }

  /**
   * Docker did not answer or the driver has not left: the attempt closes as a killed visit and the run is stored
   * STOPPED. A Docker that did not answer leaves a stop_cleanup document, which the reconciler works off.
   */
  private async closeUnconfirmed(
    key: string,
    run: RunEntity,
    silent: boolean,
    by?: string,
  ): Promise<PipelineResult | null> {
    if (silent) await this.documents.putDocument(run, STOP_CLEANUP, run.currentStep);
    const fresh = await this.runs.findRun(key);
    if (fresh?.status !== 'running') return null;
    await closeStopped(this.visits, this.clock, fresh, by);
    return { exitCode: 0, message: `${key} stopped` };
  }

  protected untilIdle(key: string): Promise<boolean> {
    const deadline = this.clock.now() + 20_000;
    return new Promise((resolve) => {
      const tick = (): void => {
        if (!this.inflight.has(key)) {
          resolve(true);
          return;
        }
        if (this.clock.now() >= deadline) {
          resolve(false);
          return;
        }
        setTimeout(tick, 200);
      };
      tick();
    });
  }

  async busy(key: string, ownClaim = false): Promise<boolean> {
    if (!ownClaim && this.inflight.has(key)) {
      return true;
    }
    const existing = await this.runs.findRun(key);
    if (!existing) {
      return false;
    }
    return this.runs.held(existing);
  }

  keyError(key: string): PipelineResult | null {
    try {
      assertKey(key);
      return null;
    } catch (error) {
      return { exitCode: 1, message: error instanceof Error ? error.message : 'key is invalid' };
    }
  }
}

function targetError(path: string | undefined): string | null {
  if (path === undefined) return null;
  if (!existsSync(path) || !statSync(path).isDirectory()) return 'path is not a directory';
  return null;
}
