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
import type { RunOutcome } from '../../core/errors/run-outcome';
import { refusedOutcome } from '../../core/errors/run-outcome';
import { writeRunState } from '../../history/run-state';
import { reportFailure } from '../../steps/shared/visits/step-failure';
import { backgroundWork } from '../../core/runtime/background-work';
import { flagError } from '../commands/flag-error';
import { stepElapsed } from '../commands/halting/stop-close';
import type { Reconciler } from '../reconciler/reconciler';
import type { RunDriver } from './driving/run-driver';
import type { StartGate } from '../commands/start-gate';
import type { RunInstructions } from './run-instructions';
import type { StepName } from '../../contract/steps/steps';
import { STEPS } from '../../contract/steps/steps';
import { RunDrives } from './interrupt/drives';
import { RunHolds } from './interrupt/holds';
import type { InterruptCommand, Interrupted } from './interrupt/running';
import { RunningInterrupt } from './interrupt/running';
import { StopInterrupt } from './interrupt/stop-run';

export class RunLifecycle implements OnApplicationBootstrap {
  private readonly logger = new Logger('PipelineService');
  private readonly work = backgroundWork.owner('RunLifecycle');
  private readonly drives: RunDrives;
  private readonly holds = new RunHolds();
  private readonly running: RunningInterrupt;
  private readonly stopping: StopInterrupt;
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
  ) {
    this.drives = new RunDrives(runs, runStop);
    this.running = new RunningInterrupt(
      runs,
      documents,
      visits,
      clock,
      sandbox,
      config,
      runStop,
      this.drives,
      this.holds,
    );
    this.stopping = new StopInterrupt(runs, visits, runStop, this.drives, this.running, (key) => this.keyError(key));
  }

  async onApplicationBootstrap(): Promise<void> {
    this.keeper.drivenBy(() => this.drives.keys());
    this.runs.drivenBy(() => this.drives.keys());
    await this.runs.settleStaleRunning();
    await this.reconciler.start((key) => this.drives.claimed(key));
  }

  async startDetached(key: string, options: StepOptions = {}, only?: StepName): Promise<RunOutcome> {
    if (this.drives.claimed(key) || this.running.blocked(key)) return refusedOutcome(busyResult(key));
    const taken = this.claimKey(key);
    let started = false;
    try {
      await taken;
      // A refusal leaves the run to the one that owns it: nothing is handed back.
      const refused = await this.refusal(key);
      if (refused) return refused;
      const prepared = await this.prepareDetached(key, options, only);
      if ('kind' in prepared) {
        await this.handBack(key, false);
        return prepared;
      }
      const { step } = prepared;
      started = true;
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
          .finally(() => this.drives.release(key)),
      );
      return { kind: 'started' };
    } finally {
      if (!started) await this.drives.release(key);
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
  private async refusal(key: string): Promise<RunOutcome | null> {
    const invalid = this.keyError(key);
    if (invalid) return refusedOutcome(invalid);
    return (await this.busy(key, true)) ? refusedOutcome(busyResult(key)) : null;
  }

  private async prepareDetached(
    key: string,
    options: StepOptions,
    only?: StepName,
  ): Promise<{ step: StepName } | RunOutcome> {
    const existing = await this.runs.findRun(key);
    if (!only && existing?.status === 'done') return { kind: 'done' };
    const step = only ?? existing?.currentStep ?? STEPS[0];
    const validated = await this.validateDetachedStep(key, step, options, existing?.prompt);
    return typeof validated === 'string' ? { step: validated } : refusedOutcome(validated);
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

  stop(key: string, by?: string): Promise<RunOutcome> {
    return this.stopping.stop(key, by);
  }

  /** Waits for the run's drive to leave, then takes the run's hold; see RunningInterrupt.interrupt. */
  interrupt(key: string, options: { command: InterruptCommand }): Promise<Interrupted> {
    return this.running.interrupt(key, options);
  }

  leaving(key: string): ReturnType<RunningInterrupt['leaving']> {
    return this.running.leaving(key);
  }

  /** The server closes: the waiting interrupts end with ServerClosing and no later one waits. */
  close(): void {
    this.running.close();
  }

  /**
   * Runs a step's work as its drive: the key is claimed until the work ends. A key that a drive claims or an interrupt
   * holds or waits on refuses the work with `refused`, before anything is claimed.
   */
  async claimDrive<T>(key: string, refused: T, work: () => Promise<T>): Promise<T> {
    if (this.drives.claimed(key) || this.running.blocked(key)) return refused;
    const taken = this.claimKey(key);
    try {
      await taken;
      return await work();
    } finally {
      await this.drives.release(key);
    }
  }

  /** The claim and the halt's clear are one step: a Stop that arrives during the claim halts the drive that follows. */
  private claimKey(key: string): Promise<void> {
    const taken = this.drives.claim(key);
    this.runStop.clear(key);
    return taken;
  }

  claimed(key: string): boolean {
    return this.drives.claimed(key);
  }

  async busy(key: string, ownClaim = false): Promise<boolean> {
    if (this.running.blocked(key) || (!ownClaim && this.drives.claimed(key))) {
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
