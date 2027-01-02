import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { IsNull } from 'typeorm';
import { ConnectionsService } from '../../auth/connections/connections.service';
import { AppConfig } from '../../config/env/env';
import { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { handBackStart } from '../../history/backlog/task-rows';
import { RunStop } from '../../agent/run/stop';
import { PlaceKeeper } from '../places/place-keeper';
import { markedInterval } from '../../core/output/entered-marks';
import { Clock } from '../../core/clock';
import { failedAttemptLaunches, loopMark } from '../../core/errors/pipeline-result';
import { SERVER_INSTANCE } from '../../core/runtime/server-instance';
import { backgroundWork } from '../../core/runtime/background-work';
import { passRegister, type RegisteredPass } from '../../core/runtime/pass-register';
import type { RunEntity, StepStatEntity } from '../../history/entities';
import { CommandRepository } from '../../history/commands/command.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunSettings } from '../../history/accounts/run-settings';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { RuntimeCooldownRepository } from '../../history/waits/runtime-cooldown.repository';
import { DiskGuard } from '../housekeeping/disk-guard';
import { RendererClient } from '../../sandbox/render/renderer-client';
import { SandboxService } from '../../sandbox/sandbox.service';
import { releaseLegacyChatLock } from '../housekeeping/legacy-chat-lock';
import { CommandService } from '../commands/command.service';
import { EpicLeftovers } from '../subtasks/epic-leftovers';
import { MergeWatch } from '../merges/merge-watch';
import { RunSettler, relaunchKey, type RelaunchDecision } from '../lifecycle/run-settler';
import { StallWatch } from './stall-watch';
import { StoppedCleanup } from '../commands/halting/stopped-cleanup';
import { ReconcilerResumes } from './resumes';
import { StartGate } from '../commands/start-gate';
import { MessageTurnEntry } from '../commands/message-turn-entry';
import { PlannerTurns } from '../planner/turns';
import { SubtaskPort } from '../subtasks/port';

/**
 * One idempotent look at the runs and commands that a process left behind. It runs at startup and every
 * `RECONCILE_MS`, one pass at a time: a call that comes while a pass works waits for it. A run it has settled is no longer `running`, so a second pass without new facts changes nothing.
 */
@Injectable()
export class Reconciler implements OnModuleDestroy {
  private readonly logger = new Logger(Reconciler.name);
  private readonly resumes: ReconcilerResumes;
  private readonly cleanup: StoppedCleanup;
  private readonly leftovers: EpicLeftovers;
  private claimed: (key: string) => boolean = () => false;
  private readonly work = backgroundWork.owner('Reconciler');
  private timer: NodeJS.Timeout | null = null;
  private readonly registered: RegisteredPass;
  /** The pass a tick started, until it ends. A tick that finds it set does not queue another. */
  private tick: Promise<void> | null = null;
  /** When the merge watch last ran. Null before its first pass. */
  private watchedAt: number | null = null;

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly sandbox: SandboxService,
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly commands: CommandService,
    private readonly settler: RunSettler,
    cooldowns: RuntimeCooldownRepository,
    private readonly subtasks: SubtaskPort,
    private readonly mergeWatch: MergeWatch,
    disk: DiskGuard,
    private readonly commandLog: CommandRepository,
    private readonly visits: VisitRepository,
    private readonly runStop: RunStop,
    stalls: StallWatch,
    gate: StartGate,
    private readonly backlogs: BacklogRepository,
    private readonly keeper: PlaceKeeper,
    runSettings: RunSettings,
    @Optional() connections?: ConnectionsService,
    @Optional() credentials?: PersonalCredentials,
    @Optional() planChat?: PlanChatStore,
    @Optional() modules?: ModuleRef,
    @Optional() renderer?: RendererClient,
  ) {
    this.registered = passRegister.register({ name: 'reconciler pass', run: () => this.tickOnce() });
    this.cleanup = new StoppedCleanup(runs, documents, sandbox, config);
    this.leftovers = new EpicLeftovers(runs, documents, subtasks, (key) => this.claimed(key));
    this.resumes = new ReconcilerResumes(
      runs,
      documents,
      sandbox,
      config,
      clock,
      gate,
      cooldowns,
      subtasks,
      disk,
      visits,
      stalls,
      () => this.claimed,
      // Found when called, as the message turn is.
      (key) => modules?.get(PlannerTurns, { strict: false }).replying(key) ?? false,
      (run) => this.reconcile(run),
      runSettings,
      connections,
      credentials,
      planChat,
      modules
        ? (key, outage) => {
            // Found when called: PipelineService depends on the reconciler.
            modules.get(MessageTurnEntry, { strict: false }).takeMessages(key, outage);
            return Promise.resolve();
          }
        : undefined,
      modules ? (key) => modules.get(MessageTurnEntry, { strict: false }).takeStop(key) : undefined,
      renderer,
    );
  }

  /** The startup pass over the runs. `claimed` says which runs a step of this process holds. */
  async start(claimed: (key: string) => boolean): Promise<void> {
    this.claimed = claimed;
    await this.exclusive(() => this.reconcileRunsNow());
  }

  /**
   * Each start still queued, of a backlog task or of a part, with no start command accepted or executing goes back to
   * the wait it had, unless a drive of this process holds it: a queued run has no owner instance, so `ownedHere` does
   * not apply. It runs after `reconcileCommands` at startup, which settles the commands a stopped process left. A start
   * the restart lost did not fail, so the backlog's pass is woken at once to offer the tasks again.
   */
  handBackUnclaimedStarts(): Promise<void> {
    return this.exclusive(() => this.handBackQueued());
  }

  /**
   * Wakes the epic of a part that went back to its not-started wait, so its next pass sends the part again. The event
   * names the start that ended. An epic that is not between passes finds the part at its next pass.
   */
  async wakeEpicOf(part: RunEntity, event: string): Promise<void> {
    const parent = part.parentRunId === null ? null : await this.runs.findById(part.parentRunId);
    if (parent && this.subtasks.passDue(parent)) await this.subtasks.resumeParent(parent, event);
  }

  private async handBackQueued(): Promise<void> {
    let handed = false;
    for (const key of await this.runs.unclaimedStarts()) {
      if (this.claimed(key)) continue;
      try {
        const back = await handBackStart(
          (k, apply) => this.runs.change(k, apply),
          (k, change) => this.backlogs.noting(k, change),
          key,
        );
        handed ||= back;
      } catch (error) {
        this.logger.warn(
          `${key} did not go back to its planned wait: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (handed) this.keeper.backlogWake();
  }

  /** Starts the timer. Only the API server calls it. */
  schedule(): void {
    this.stop();
    this.timer = markedInterval(
      'reconciler pass',
      () => {
        void this.registered.run();
      },
      this.config.env.RECONCILE_MS,
    );
  }

  /** Stops the timer and waits for the pass that runs, so nothing reads the database after it closes. */
  async onModuleDestroy(): Promise<void> {
    this.stop();
    this.registered.forget();
    await this.work.close();
    await this.leftovers.close();
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** A tick while an earlier tick's pass runs or waits is skipped. A failed tick is logged and the next one runs. */
  private tickOnce(): Promise<void> {
    if (this.tick) return Promise.resolve();
    const tick = this.work.track(
      this.reconcileAll()
        .catch((error: unknown) => {
          this.logger.warn(`reconcile failed: ${error instanceof Error ? error.message : String(error)}`);
        })
        .finally(() => {
          this.tick = null;
        }),
    );
    this.tick = tick;
    return tick;
  }

  /** Runs `work` after the pass in flight has settled, whether it succeeded or failed. The caller sees its own result. */
  private exclusive(work: () => Promise<void>): Promise<void> {
    return this.work.queue(work);
  }

  reconcileAll(): Promise<void> {
    return this.exclusive(async () => {
      await this.reconcileRunsNow();
      await this.cleanup.run();
      await this.settleEndedRelaunches();
      await this.resumeWaits();
      await this.resumeSubtaskParents();
      await this.resumeStalled();
      await this.watchMerges();
      await this.reconcileCommands();
    });
  }

  reconcileRuns(): Promise<void> {
    return this.exclusive(() => this.reconcileRunsNow());
  }

  /** The runs in `running`, whatever their reason: a Stop in flight is a `running` status too. */
  private async reconcileRunsNow(): Promise<void> {
    for (const run of await this.runs.listRuns({ status: 'running' })) {
      try {
        await this.reconcile(run);
      } catch (error) {
        this.logger.warn(`reconcile of ${run.key} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** See `ReconcilerResumes`. */
  resumeWaits(): Promise<void> {
    return this.resumes.resumeWaits();
  }

  resumeStalled(): Promise<void> {
    return this.resumes.resumeStalled();
  }

  resumeSubtaskParents(atStart = false): Promise<void> {
    return this.resumes.resumeSubtaskParents(atStart);
  }

  /** The done runs are looked at through the code host every `MERGE_WATCH_MIN` minutes, not on every tick. */
  async watchMerges(): Promise<void> {
    const now = this.clock.now();
    if (this.watchedAt !== null && now - this.watchedAt < this.config.env.MERGE_WATCH_MIN * 60_000) return;
    this.watchedAt = now;
    await this.mergeWatch.run();
    await this.leftovers.run();
  }

  /** The commands a process left `accepted` or `executing`. */
  reconcileCommands(): Promise<void> {
    return this.commands.recover();
  }

  async reconcile(seen: RunEntity): Promise<void> {
    if (this.runs.leaving()) return;
    const run = await this.runs.findRun(seen.key);
    if (run?.status !== 'running') return;
    if (this.ownedHere(run)) return;
    if (await releaseLegacyChatLock(this.runs, this.documents, this.sandbox, run)) return;
    if (await this.settler.settleRebase(run)) return;
    const deadAttempt = run.activeAttempt;
    const decision = await this.settler.settleAttempt(run, () => this.relaunchDecision(run, deadAttempt));
    if (decision?.relaunch) await this.commands.runAccepted(run.key);
  }

  /**
   * Whether the attempt a restart cut is started again, under the same `MAX_LAUNCHES` rule as the driver. A run with
   * a Stop pending or halted is not. The attempt a planned restart cut (a run with the leave mark) does not count
   * toward the limit. The key names the dead attempt, so two passes over it make one command and two
   * attempts never share one.
   */
  private async relaunchDecision(run: RunEntity, deadAttempt: string | null): Promise<RelaunchDecision> {
    const stopped =
      (await this.commandLog.pending(run.id)).some((command) => command.type === 'stop') ||
      this.runStop.halted(run.key);
    if (stopped) return { relaunch: false, cause: 'stop' };
    if (deadAttempt === null || run.currentStep === 'done') return { relaunch: false, cause: null };
    const mark = loopMark(await this.documents.latestBody(run.key, 'loop_mark'));
    const stats = await this.visits.listStats(run.id);
    if (
      failedAttemptLaunches(stats, run.currentStep, mark, run.leftAt ? null : deadAttempt) >=
      this.config.env.MAX_LAUNCHES
    ) {
      return { relaunch: false, cause: 'limit' };
    }
    return { relaunch: true, idempotencyKey: relaunchKey(deadAttempt) };
  }

  /**
   * A relaunch stored with a cut visit can end before its step takes the run: it failed, a Stop took its place, or
   * the server stopped again. Nothing would start such a run, so it is saved as a run nobody relaunches. A run is
   * left alone while a command of it is pending or a step of this process holds it, and when it moved since it was read.
   */
  async settleEndedRelaunches(): Promise<void> {
    const idle = await this.runs.listRuns({ status: 'waiting', stateReason: IsNull(), activeAttempt: IsNull() });
    const latest = await this.visits.latestVisits(idle.map((run) => run.id));
    for (const run of idle) {
      const cut = latest.get(run.id);
      if (cut?.killReason !== 'process died') continue;
      try {
        await this.settleEndedRelaunch(run, cut);
      } catch (error) {
        this.logger.warn(
          `relaunch of ${run.key} was not settled: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  private async settleEndedRelaunch(
    run: RunEntity,
    cut: Pick<StepStatEntity, 'id' | 'attemptId' | 'finishedAt'>,
  ): Promise<void> {
    if (cut.attemptId === null) return;
    const stored = await this.commandLog.listForRun(run.id);
    const relaunch = stored.find((command) => command.idempotencyKey === relaunchKey(cut.attemptId!));
    const pending = stored.some(
      (command) => command.type !== 'stop' && ['accepted', 'executing'].includes(command.state),
    );
    // The claim is read after the commands: a start that finished in between is still held by this process.
    if (!relaunch || pending || this.claimed(run.key)) return;
    await this.settler.endRelaunch(run, cut, relaunch);
  }

  /** The owner is this process and its step is in flight. */
  private ownedHere(run: RunEntity): boolean {
    return run.ownerInstance === SERVER_INSTANCE && this.claimed(run.key);
  }
}
