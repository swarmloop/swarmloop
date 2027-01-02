import { existsSync, realpathSync, statSync } from 'fs';
import type { AppConfig } from '../../../config/env/env';
import type { RunStop } from '../../../agent/run/stop';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import type { Clock } from '../../../core/clock';
import type { ProjectAppendService } from '../../../steps/prepare/project-append.service';
import type { StepRegistry } from '../../../steps/step.registry';
import type { PipelineResult, StepOptions } from '../../../core/errors/pipeline-result';
import { busyResult, isStep, isLoopStep, settle } from '../../../core/errors/pipeline-result';
import { REASON } from '../../../contract/states/run-state';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { stopEnd } from '../../commands/halting/stop-end';
import type { StepName } from '../../../contract/steps/steps';
import { STEPS } from '../../../contract/steps/steps';
import { assertInsideWork, workRoots } from '../../../sandbox/mounts/allowed-path';
import { flagError } from '../../commands/flag-error';
import { writeRunState } from '../../../history/run-state';
import type { RunGuards } from '../run-guards';
import type { AgentDoor } from '../../../steps/shared/agent-start/agent-door';
import { HopGate } from './hop-gate';
import { FOLLOWING, HopReads } from './hop-reads';
import { HopRun } from './hop-run';
import { HopStats } from './hop-stats';
import { StepRow } from './step-row';
import type { AdmittedStart } from '../../../steps/shared/agent-start/start-refused';
import { runInHaltScope, outsideHaltScope } from '../../../core/runtime/halt-scope';
import { PlannerTurnPass } from '../../planner/turn-pass';
import type { StartGate } from '../../commands/start-gate';
import type { SubtaskPort } from '../../subtasks/port';
import type { LimitRelease } from '../../../steps/shared/limits/limit-release';
import type { ReportRefresh } from '../../../steps/shared/reports/report-refresh';
import type { PlannerTurns } from '../../planner/turns';
import type { RunMoves } from '../../../steps/shared/base-moves/run-moves';

export class RunDriver {
  private readonly hop: HopGate;
  private readonly reads: HopReads;
  private readonly pass: PlannerTurnPass;
  /** The stats each driven run holds, by run key. */
  private readonly held = new Map<string, HopStats>();

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly registry: StepRegistry,
    private readonly config: AppConfig,
    private readonly visits: VisitRepository,
    private readonly runStop: RunStop,
    private readonly clock: Clock,
    private readonly projects: ProjectAppendService,
    private readonly guards: RunGuards,
    gate: StartGate,
    private readonly door: AgentDoor,
    private readonly subtasks?: SubtaskPort,
    private readonly limits?: LimitRelease,
    private readonly reportRefresh?: ReportRefresh,
    private readonly turns?: PlannerTurns,
    private readonly moves?: RunMoves,
  ) {
    this.hop = new HopGate(gate, guards, runs, door, subtasks);
    this.reads = new HopReads(documents, config, guards, this.hop, turns);
    this.pass = new PlannerTurnPass(runs, turns, door, this.hop, (key) => this.execute('plan', key, { auto: true }));
  }

  async savedStep(
    key: string,
    keyError: (key: string) => PipelineResult | null,
    busy: (key: string) => Promise<boolean>,
  ): Promise<{ step: StepName } | PipelineResult> {
    const invalid = keyError(key);
    if (invalid) return invalid;
    if (await busy(key)) return busyResult(key);
    const existing = await this.runs.findRun(key);
    if (existing?.status === 'done') return { exitCode: 0, message: `${key} is done` };
    const step = existing?.currentStep ?? STEPS[0];
    if (!isStep(step)) return { exitCode: 1, message: `${step} is unknown` };
    return { step };
  }

  /** Drives the run, then tells its parent, if it has one, that this subtask changed. */
  async drive(name: StepName, key: string, options: StepOptions): Promise<PipelineResult> {
    return outsideHaltScope(async () => {
      const wake = await this.subtasks?.leavingKey(key);
      const opened = wake
        ? async () =>
            outsideHaltScope(async () => {
              await this.subtasks?.notifyParent(key, wake);
            })
        : undefined;
      try {
        if (options.auto !== true) await this.limits?.release(key);
        return await this.driveSteps(name, key, opened ? { ...options, opened } : options);
      } finally {
        await this.subtasks?.notifyParent(key);
      }
    });
  }

  /** The drive of a run holds its visit stats from the first read until a step runs; a step that runs for the drive drops them. */
  private async driveSteps(name: StepName, key: string, options: StepOptions): Promise<PipelineResult> {
    const stats = new HopStats(this.visits);
    this.held.set(key, stats);
    try {
      return await this.hops(name, key, options, stats);
    } finally {
      this.held.delete(key);
    }
  }

  private async hops(name: StepName, key: string, options: StepOptions, stats: HopStats): Promise<PipelineResult> {
    let step = name;
    let stepOptions = options;
    let manual = options.auto !== true;
    let result: PipelineResult = { exitCode: 0, message: `${key} started` };
    let ran = false;
    const declined = new Set<string>();
    const row = new StepRow(this.config.env.MAX_RETURNS);
    for (;;) {
      const hop = new HopRun(this.runs, key);
      const rebased = await this.takeRebase(key);
      if (this.runStop.halted(key)) {
        return { exitCode: ran ? 0 : 1, message: `${key} stopped` };
      }
      if (rebased) {
        // A taken rebase relaunches the run on a new head: a new round, as a person's start.
        step = rebased;
        manual = true;
        row.reset();
      }
      const turn = await this.turn(key, step, stepOptions, declined, hop, ran, result);
      if ('end' in turn) return turn.end;
      // Every turn that goes on is counted for the step it is about: the one it opens, or the current one when it opens none.
      const opens = 'again' in turn ? step : turn.open;
      if (!row.take(opens)) return this.reads.blockRepeat(opens, hop, result);
      if ('again' in turn) {
        stepOptions = turn.again;
        continue;
      }
      step = turn.open;
      stepOptions = turn.options;
      this.door.takeRefusal(key);
      result = await this.execute(
        step,
        key,
        { ...stepOptions, opened: this.hop.opening(key, step, turn.start, stepOptions) },
        hop,
      );
      const refusal = this.door.takeRefusal(key);
      ran = true;
      if (manual) {
        await this.markLoop(hop, stats);
        manual = false;
      }
      if (this.runStop.halted(key)) {
        return result;
      }
      const after = await this.reads.nextHop(step, key, result, stepOptions, refusal, hop, stats);
      if ('end' in after) return after.end;
      // A server that left its runs on a stop signal opens no next step: it ends the drive as a drive with none does.
      if (this.runs.leaving()) return result;
      if ('again' in after) {
        if (after.rebase) row.reset();
        if (after.launches !== undefined) row.relaunch(step, after.launches);
        stepOptions = after.again;
        continue;
      }
      step = after.next;
      stepOptions = FOLLOWING;
    }
  }

  /** What one turn does before a step opens: end the drive, go on from a planner's answer with no step, or open a step. */
  private async turn(
    key: string,
    step: StepName,
    stepOptions: StepOptions,
    declined: Set<string>,
    hop: HopRun,
    ran: boolean,
    result: PipelineResult,
  ): Promise<
    { end: PipelineResult } | { again: StepOptions } | { open: StepName; options: StepOptions; start: AdmittedStart }
  > {
    const gate = await this.hop.passGate(key, step, stepOptions, hop);
    if ('message' in gate) return { end: { exitCode: ran ? 0 : 1, message: gate.message } };
    // A planner answered the question of a start that was refused: the step goes on from the answer.
    if ('again' in gate) return { again: gate.again };
    const taken = await this.pass.run(key, declined, hop);
    if (taken && 'message' in taken) return { end: { exitCode: ran ? 0 : 1, message: taken.message } };
    // A planner answered the question of a turn that was refused: the drive goes on from the answer.
    if (taken && 'again' in taken) return { again: taken.again };
    if (taken) return { open: taken.step, options: FOLLOWING, start: gate.start };
    // The question waits for the planner, or for the person it was escalated to: nothing runs.
    if (await this.reads.waitsOnQuestion(key, hop)) return { end: result };
    return { open: step, options: stepOptions, start: gate.start };
  }

  /**
   * The rebase a working part was sent, taken once no move of the run is in flight; the step it goes on at, or null. A
   * halted run takes none: its move wait ends on the halt, and the drive leaves.
   */
  private async takeRebase(key: string): Promise<StepName | null | undefined> {
    await this.moves?.whenNoMove(key, this.runStop.signal(key)).catch(() => undefined);
    if (this.runStop.halted(key)) return null;
    return (await this.subtasks?.applyPendingRebase(key)) as StepName | null | undefined;
  }

  private async markLoop(hop: HopRun, held: HopStats): Promise<void> {
    const run = await hop.row();
    if (!run) {
      return;
    }
    const stats = await held.of(run.id);
    const mark = stats.reduce((max, item) => Math.max(max, item.id), 0);
    await this.documents.putDocument(run, 'loop_mark', `${mark}\n`);
  }

  async execute(
    name: StepName,
    key: string,
    options: StepOptions,
    hop = new HopRun(this.runs, key),
  ): Promise<PipelineResult> {
    // A step never starts while a move of its run runs: it opens the moved tree, and a move sent after that is queued.
    // A halt ends that wait, and the step does not start (null).
    const release = await this.moves?.beginStep(key, this.runStop.signal(key)).catch(() => null);
    if (release === null) return { exitCode: 1, message: `${key} stopped` };
    try {
      return await this.open(name, key, options, hop);
    } finally {
      release?.();
    }
  }

  private async open(name: StepName, key: string, options: StepOptions, hop: HopRun): Promise<PipelineResult> {
    const pendingError = await this.applyPending(key);
    if (pendingError) {
      return { exitCode: 1, message: pendingError };
    }
    const step = this.registry.get(name);
    if (step) {
      const stats = this.held.get(key) ?? new HopStats(this.visits);
      const answerErrors = options.answerErrors ?? (await this.reads.answerErrorsOf(name, hop, stats));
      try {
        return await runInHaltScope(this.runStop.signal(key), () =>
          step.execute(key, answerErrors ? { ...options, answerErrors } : options, (run) =>
            outsideHaltScope(async () => {
              await this.reportRefresh?.refresh(run);
            }),
          ),
        );
      } finally {
        stats.drop();
      }
    }
    // Without a service for the step, the driver runs it from here. Only a registry without that step gets this far.
    const prior = await this.runs.findRun(key);
    const previousStep = prior?.currentStep ?? name;
    const previousStatus = prior?.status ?? 'waiting';
    await this.runs.begin(key, name);
    let targetPath: string | null = null;
    if (options.path) {
      assertInsideWork(options.path, workRoots(this.config));
      targetPath = realpathSync(options.path);
    }
    const settled = settle(previousStep, previousStatus, name, 'failed');
    const line = `${this.clock.iso()} ${name} not implemented`;
    const end = stopEnd(isLoopStep(name) ? REASON.loopLimit : ERROR_CODES.STEP_FAILED, line);
    await this.runs.change(key, (run) => {
      if (targetPath !== null) run.targetPath = targetPath;
      writeRunState(run, {
        status: end.status,
        currentStep: settled.currentStep,
        reason: end.reason,
      });
    });
    return { exitCode: 1, message: line };
  }

  async applyPending(key: string): Promise<string | null> {
    try {
      await this.projects.flush(key);
      return null;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'repository failed';
      const run = await this.runs.findRun(key);
      if (run) {
        let failing = false;
        const failed = await this.runs.change(key, (row) => {
          failing = row.status !== 'running';
          if (failing) writeRunState(row, { status: 'failed', at: this.clock.iso() });
        });
        if (failing) await this.documents.putDocument(failed, 'error', `${message}\n`);
      }
      return message;
    }
  }

  async missingInput(name: StepName, key: string, options: StepOptions): Promise<string | null> {
    return this.registry.get(name)?.missingInput(key, options) ?? null;
  }

  async start(
    name: StepName,
    key: string,
    options: StepOptions,
    busy: (key: string) => Promise<boolean>,
  ): Promise<PipelineResult> {
    return outsideHaltScope(async () => {
      const flagged = flagError(this.registry.get(name), options);
      if (flagged) return { exitCode: 1, message: flagged };
      const pathError = targetError(options.path);
      if (pathError) return { exitCode: 1, message: pathError };
      const missing = await this.missingInput(name, key, options);
      if (missing) return { exitCode: 1, message: `${missing} is missing` };
      if (await busy(key)) return busyResult(key);
      const unfit = await this.guards.workspaceStop(key, name);
      if (unfit) return { exitCode: 1, message: unfit };
      return this.execute(name, key, options);
    });
  }
}

function targetError(path: string | undefined): string | null {
  if (path === undefined) return null;
  if (!existsSync(path) || !statSync(path).isDirectory()) return 'path is not a directory';
  return null;
}
