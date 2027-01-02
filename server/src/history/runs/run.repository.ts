import { agentFor } from '../../config/agents/agents';
import type { StoredAgents } from '../../contract/api';
import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { randomUUID } from 'crypto';
import { Clock } from '../../core/clock';
import { KeyedQueue } from '../../core/runtime/concurrency/keyed-queue';
import { SERVER_INSTANCE } from '../../core/runtime/server-instance';
import { adoptRow, runOf } from './run-read';
import { claimedColumns, inStatusChange } from '../run-state';
import { addOutcomeChange, lockOutcome } from '../kept-figures/run-outcome';
import { heldBy, whileLettingGo } from '../held-runs';
import {
  followRun,
  keepHeldRunning,
  latestStatuses,
  removeOpen,
  setAgain,
  settleStaleRunning,
  tellStatuses,
  writeHeldRow,
} from '../step-status';
import { FINISHED_ROW } from '../stats/finished';
import { pipelineStepOf } from '../../contract/steps/steps';
import { keepRequirementsOf, leaveRuns, releaseRun, releaseUnmergedRun, type ReleaseChange } from './run-release';
import { claimedRow, waitingRow } from './run-new-rows';
import { heldPlaces, type PlaceHolder, unclaimedStarts } from './run-state-sql';
import { writeRunChange, type RunChangeDeps } from './conditional-write';
import { RunOpenItems } from './run-open-items';
import { RunRecords } from './run-records';
import { RunRemoval } from './run-removal';
import { transaction } from '../database/transaction';
import { touchBacklog } from '../backlog/rows/change-times';
import { moveSettledCount } from '../kept-figures/units/settled-counts';
import { pidAlive } from '../database/pid-alive';
import { SubtaskOrders } from './subtasks/subtask-orders';
import { RunReads } from './reads/run-reads';
import { LiveHub } from '../../live/live.hub';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { isUniqueViolation, uniqueConstraintOf } from '../database/driver-errors';
import { runBusy } from '../commands/run-busy';
import { BacklogEntity } from '../backlog/backlog.entities';
import { RunEntity, StepStatEntity } from '../entities';
import type { LastPassFailure } from '../../contract/views/run-summary';

/** The unique constraint of `runs.key`: a start that breaks it lost the race for the key. */
const RUN_KEY_CONSTRAINT = 'UQ_5ea9cda5f88a328ec492cbbe82d';

/** Whether the run's backlog lets it change: a run with no backlog does; a paused or deleted backlog, or one that is gone, does not. */
async function backlogOpen(manager: EntityManager, run: RunEntity): Promise<boolean> {
  if (run.backlogId === null) return true;
  const backlog = await manager
    .getRepository(BacklogEntity)
    .findOne({ select: { paused: true, deleting: true }, where: { id: run.backlogId } });
  return !backlog || (!backlog.paused && !backlog.deleting);
}

/**
 * Whether a backlog's run may be taken now: its backlog is not paused and its task was not skipped or merged since the
 * start read it, nor changed since (when a revision is given), and the run has not ended. A run with no backlog may.
 */
async function startable(manager: EntityManager, run: RunEntity, revision?: number): Promise<boolean> {
  if (run.backlogId === null) return true;
  const settledTask = run.taskStatus === 'skipped' || run.taskStatus === 'merged';
  const changed = revision !== undefined && run.taskRevision !== revision;
  return !settledTask && !changed && run.status !== 'done' && (await backlogOpen(manager, run));
}

@Injectable()
export class RunRepository extends RunReads {
  private readonly changes = new KeyedQueue({ owner: 'RunRepository.changes' });
  private readonly records: RunRecords;
  private isLeaving = false;

  constructor(
    private readonly config: AppConfig,
    private readonly clock: Clock,
    @InjectRepository(RunEntity) runs: Repository<RunEntity>,
    @InjectDataSource() dataSource: DataSource,
    private readonly openItems: RunOpenItems,
    subtaskOrders: SubtaskOrders,
    private readonly removal: RunRemoval,
    @Optional() private readonly live?: LiveHub,
  ) {
    super(runs, dataSource, subtaskOrders);
    this.records = new RunRecords(
      runs,
      (key, apply) => this.changes.run(key, () => writeRunChange(this.changeDeps(), key, apply, true)),
      live,
    );
    this.recordStartWait = this.records.recordStartWait.bind(this.records);
  }

  /** The queued writes end before the database closes, and a later write is refused. */
  async onModuleDestroy(): Promise<void> {
    await this.changes.close();
  }

  /** Stores the fingerprint without a run change: no revision, no update time, no notice. */
  recordSubtaskFingerprint(parent: RunEntity, subtaskFingerprint: string): Promise<void> {
    return this.records.recordSubtaskFingerprint(parent, subtaskFingerprint);
  }

  /** Stores the final figures of a done run that has none and whose done time is still `doneAt`; false when the run is not in that state any more. */
  storeFinalFigures(id: number, doneAt: string | null, finalFigures: string): Promise<boolean> {
    return this.records.storeFinalFigures(id, doneAt, finalFigures);
  }

  /** Merges the base tips of some repositories into the run's own, without a run change. A key with no run changes nothing. */
  recordBaseTips(key: string, tips: Record<string, string>): Promise<void> {
    return this.records.recordBaseTips(key, tips);
  }

  /**
   * The one door for a change to a run's row. `apply` reads the row it is given and only sets columns on it: it
   * starts nothing and writes nothing else, and it may run again. The changed columns are written on the condition
   * that each still holds the value `apply` read; a write that lost to another writer applies again on the row as
   * it is now. Calls for one run go one at a time. Returns the stored row. Nothing is written when nothing changed.
   */
  change(key: string, apply: (run: RunEntity) => void): Promise<RunEntity> {
    return this.changes.run(key, async () => (await writeRunChange(this.changeDeps(), key, apply, false)) as RunEntity);
  }

  /**
   * `change` for a run of a backlog: the same write, except that a paused backlog, a skipped or merged task, an
   * ended run and, when `revision` is given, a task whose revision moved since it was read change nothing. These are
   * read in the transaction that reads the run, so a pause or a skip that lands before the write is always seen, and
   * one that lands later waits for it. Returns null, with nothing written, then.
   */
  changeUnlessBacklogPaused(
    key: string,
    apply: (run: RunEntity) => void,
    revision?: number,
  ): Promise<RunEntity | null> {
    return this.changes.run(key, () =>
      writeRunChange(this.changeDeps(), key, apply, false, (manager, run) => startable(manager, run, revision)),
    );
  }

  /** The runs of a backlog's tasks and their parts' parents, read by the backlog id on its index: each key, status and parent. */
  backlogRuns(backlogId: number): Promise<Pick<RunEntity, 'key' | 'status' | 'parentRunId'>[]> {
    return this.runs.find({ select: { key: true, status: true, parentRunId: true }, where: { backlogId } });
  }

  /** Sets or clears the failure of the run's last pass in a single statement, without a state change. */
  recordPassFailure(key: string, failure: LastPassFailure | null): Promise<void> {
    return this.records.recordPassFailure(key, failure);
  }

  /** Stores the title in a single statement and tells the dashboard. */
  recordTitle(run: RunEntity, title: string): Promise<void> {
    return this.records.recordTitle(run, title);
  }

  /** Depth is one: a subtask never splits into subtasks of its own. */
  assertSplittable(run: RunEntity): void {
    if (run.parentRunId !== null) {
      throw new SwarmloopError('a subtask cannot be split');
    }
  }

  /** A waiting run row that is not stored yet. */
  newWaitingRun(
    key: string,
    targetPath: string | null,
    startedBy: string | null = null,
    agents: StoredAgents | null = null,
  ): RunEntity {
    return waitingRow((row) => this.runs.create(row), this.config, this.clock, key, targetPath, startedBy, agents);
  }

  /** The waiting row of a subtask, linked to its parent in the same write that creates it. It belongs to the person of its parent. */
  async openSubtask(
    key: string,
    parentRunId: number,
    taskId: string,
    startedBy: string | null = null,
    agents: StoredAgents | null = null,
  ): Promise<RunEntity> {
    const run = Object.assign(this.newWaitingRun(key, null, startedBy, agents), { parentRunId, taskId });
    run.runtime = agentFor(this.config.env, run, 'implement').runtime;
    return this.insertRun(run);
  }

  /**
   * The runs on the whole server that hold a place, each with the id of the run it is a part of, in one query. `driven`
   * are the keys of the runs a drive of this server holds: such a run keeps its place between its steps (`heldPlaces`).
   */
  heldPlaces(driven: readonly string[] = []): Promise<PlaceHolder[]> {
    return heldPlaces(this.dataSource.manager, driven);
  }

  /** The keys of the backlog tasks queued for their turn with no start command accepted or executing, in one query. */
  unclaimedStarts(): Promise<string[]> {
    return unclaimedStarts(this.dataSource.manager);
  }

  async openWaiting(key: string, targetPath: string): Promise<RunEntity> {
    return this.insertRun(this.newWaitingRun(key, targetPath));
  }

  async begin(key: string, step: string, runner: RunEntity['runner'] = 'agent'): Promise<RunEntity> {
    return this.claim(key, step, runner);
  }

  /**
   * Marks the runs this server owns as left, for the stop signal it got. From here no run is claimed: this
   * process takes up none of them again, which would clear the mark.
   */
  async leaveOwned(): Promise<void> {
    this.isLeaving = true;
    await leaveRuns(this.dataSource, this.clock.iso());
  }

  /** Whether this server got a stop signal and left its runs. */
  leaving(): boolean {
    return this.isLeaving;
  }

  /** The server takes the run: the row of its current step reads running, in one statement by the run's key. */
  async hold(key: string): Promise<void> {
    tellStatuses(this.live, key, await writeHeldRow(this.dataSource.manager, key, true));
  }

  /** The server lets the run go: the row of its current step reads the run's stored status again. */
  async letGo(key: string): Promise<void> {
    const changed = await whileLettingGo(this.dataSource, key, () => writeHeldRow(this.dataSource.manager, key, false));
    tellStatuses(this.live, key, changed);
  }

  /** Registers the keys of the runs this server drives: each counts as held until its let-go. */
  drivenBy(source: () => readonly string[]): void {
    heldBy(this.dataSource, source);
  }

  /** At start no run is held: a running row left on a run that is not running reads the run's status. */
  settleStaleRunning(): Promise<void> {
    return settleStaleRunning(this.dataSource.manager);
  }

  /** Takes the run for a step with one conditional write. The loser of a race gets `already running`. */
  async claim(key: string, step: string, runner: RunEntity['runner'] = 'agent'): Promise<RunEntity> {
    if (this.isLeaving) throw runBusy(key);
    for (let tries = 0; tries < 2; tries++) {
      const existing = await this.findRun(key);
      if (!existing) {
        return this.insertClaimed(key, step, runner);
      }
      if (this.held(existing)) {
        break;
      }
      const runtime = agentFor(this.config.env, existing, 'implement').runtime;
      const now = this.clock.iso();
      const columns = {
        ...claimedColumns(step, randomUUID(), runner),
        runtime,
        stepStartedAt: now,
        updatedAt: now,
        revision: () => 'revision + 1',
      };
      const claimed = await inStatusChange(key, () =>
        transaction(this.dataSource, async (manager) => {
          const before = await lockOutcome(manager, existing.id);
          const result = await manager
            .getRepository(RunEntity)
            .createQueryBuilder()
            .update()
            .set(columns)
            .where('key = :key AND revision = :revision', { key, revision: existing.revision })
            .returning('*')
            .execute();
          if (!result.affected) return { affected: 0, steps: [] };
          await touchBacklog(manager, existing.backlogId, now);
          if (before) await addOutcomeChange(manager, existing.id, before);
          const row = runOf(manager, (result.raw as Record<string, unknown>[])[0]);
          return { affected: result.affected, steps: await followRun(manager, before, row) };
        }),
      );
      if (claimed.affected) {
        // Only the winner touches the live spend; a loser must not disturb the run it lost to.
        this.live?.clearSpend(key);
        tellStatuses(this.live, key, claimed.steps);
        const claimedRun = await this.runs.findOneByOrFail({ key });
        this.notify(key, Object.keys(columns), claimedRun);
        return claimedRun;
      }
    }
    throw runBusy(key);
  }

  private changeDeps(): RunChangeDeps {
    return {
      dataSource: this.dataSource,
      clock: this.clock,
      openItems: this.openItems,
      notify: (key, columns, row) => this.notify(key, columns, row),
      tell: (key, steps) => tellStatuses(this.live, key, steps),
    };
  }

  /**
   * Gives the run back after a hold that stored no visit, if it is still the holder's.
   * Another writer that took the run in between keeps it. Either way the row in the database is returned.
   */
  async release(run: RunEntity, change: ReleaseChange): Promise<RunEntity> {
    return releaseRun(this.releaseDeps(), run, change);
  }

  /**
   * The release of a run that has no merge outcome yet, and only then: the condition is in the update. False, with
   * nothing written, told or added to the figures, when the run has an outcome already.
   */
  async releaseUnmerged(run: RunEntity, change: ReleaseChange): Promise<boolean> {
    return releaseUnmergedRun(this.releaseDeps(), run, change);
  }

  private releaseDeps() {
    return {
      dataSource: this.dataSource,
      runs: this.runs,
      clock: this.clock,
      openItems: this.openItems,
      notify: (key: string, columns: readonly string[], row: RunEntity) => this.notify(key, columns, row),
      tell: (key: string, steps: readonly string[]) => tellStatuses(this.live, key, steps),
    };
  }

  /** Stores the requirements of a merged run that has none and adds them to its kept figures; false when it has them. */
  keepRequirements(runId: number, fact: { met: number; total: number }): Promise<boolean> {
    return keepRequirementsOf(this.dataSource, runId, fact);
  }

  private async insertClaimed(key: string, step: string, runner: RunEntity['runner']): Promise<RunEntity> {
    const created = claimedRow(
      (row) => this.runs.create(row),
      this.config,
      this.clock,
      key,
      step,
      randomUUID(),
      runner,
    );
    try {
      return await this.insertRun(created);
    } catch (error) {
      if (isUniqueViolation(error) && uniqueConstraintOf(error) === RUN_KEY_CONSTRAINT) {
        throw runBusy(key);
      }
      throw error;
    }
  }

  /** Stores a run copy that is not stored yet, makes it the stored row and tells the dashboard. A run row is created only here and in `CommandRepository.accept`, which creates the row of a command for a run that does not exist yet, inside its own transaction. */
  async insertRun(run: RunEntity): Promise<RunEntity> {
    const steps = await transaction(this.dataSource, async (manager) => {
      await manager.getRepository(RunEntity).save(run);
      await moveSettledCount(manager, null, run);
      await touchBacklog(manager, run.backlogId, run.updatedAt);
      return followRun(manager, null, run);
    });
    adoptRow(run, await this.runs.findOneByOrFail({ id: run.id }));
    this.live?.changed({ kind: 'run', key: run.key, columns: Object.keys(run) });
    tellStatuses(this.live, run.key, steps);
    return run;
  }

  /**
   * Tells the dashboard about a write that bypassed `change`; unless the writer names its columns, any column may have
   * changed. A writer that holds the row it stored gives it, as it is now, so what hears the change reads it no more.
   */
  notify(key: string, columns: readonly string[] = this.allColumns(), row?: RunEntity): void {
    this.live?.changed({ kind: 'run', key, columns, ...(row ? { row: { ...row } } : {}) });
  }

  private allColumns(): string[] {
    return this.dataSource.getMetadata(RunEntity).columns.map((column) => column.propertyName);
  }

  /** Stores what an agent start of a running run waits for, without a revision. Tells the dashboard when written. */
  readonly recordStartWait: RunRecords['recordStartWait'];

  /**
   * Raises the generation by one in a single statement. With a `commandId` it counts that Replay once, however often it
   * runs; without one it raises the generation every time.
   */
  bumpGeneration(key: string, commandId?: string): Promise<void> {
    return this.records.bumpGeneration(key, commandId);
  }

  /** Marks the worktrees of a run as removed by retention, in a single statement. */
  markWorkspaceRemoved(key: string): Promise<void> {
    return this.records.markWorkspaceRemoved(key);
  }

  /** A run that comes back to work has files again, so its next retention clean is due. */
  clearWorkspaceRemoved(key: string): Promise<void> {
    return this.records.clearWorkspaceRemoved(key);
  }

  /** Drop this run's rows and the files swarmloop stored for it. The worktrees, agent state and /tmp folders go through RunFolders. */
  async remove(run: RunEntity): Promise<void> {
    await this.removal.remove(run);
  }

  /**
   * Marks the steps a rebase runs again: each of the listed steps that has a visit gets an unfinished row that reads
   * `again`, and its visit is left as it is. One read of the finished rows and one upsert; a step with no visit gets none.
   */
  async markAgain(run: Pick<RunEntity, 'id' | 'key'>, steps: readonly string[]): Promise<void> {
    if (steps.length === 0) return;
    const changed = await transaction(this.dataSource, async (manager) => {
      const visited = await manager
        .getRepository(StepStatEntity)
        .find({ select: { step: true }, where: { runId: run.id, step: In(steps), ...FINISHED_ROW } });
      const marked = await setAgain(
        manager,
        run.id,
        visited.map(({ step }) => step),
      );
      return [...marked, ...(await keepHeldRunning(manager, run.key))];
    });
    tellStatuses(this.live, run.key, changed);
  }

  /**
   * Removes the `again` rows of the steps a Replay leaves out: the newest row of each step is read once, and one delete
   * removes the unfinished rows that read `again` and whose run step is not in `kept`. A reviewer's row belongs to its
   * code review. Nothing is deleted when none is left out.
   */
  async dropAgain(run: Pick<RunEntity, 'id' | 'key'>, kept: readonly string[]): Promise<void> {
    const removed = await transaction(this.dataSource, async (manager) => {
      const newest = (await latestStatuses(manager, [run.id])).get(run.id) ?? new Map<string, string>();
      const left = [...newest]
        .filter(([step, status]) => status === 'again' && !kept.includes(pipelineStepOf(step)))
        .map(([step]) => step);
      return left.length > 0 ? removeOpen(manager, run.id, left) : [];
    });
    tellStatuses(this.live, run.key, removed);
  }

  held(run: RunEntity): boolean {
    return (
      run.status === 'running' &&
      (pidAlive(run.ownerPid) || (run.ownerInstance === SERVER_INSTANCE && run.activeAttempt !== null))
    );
  }
}
