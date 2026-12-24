import { agentFor } from '../../config/agents/agents';
import type { StoredAgents } from '../../contract/api';
import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, FindOptionsWhere, In, Repository } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { randomUUID } from 'crypto';
import { Clock } from '../../core/clock';
import { KeyedQueue } from '../../core/runtime/keyed-queue';
import { SERVER_INSTANCE } from '../../core/runtime/server-instance';
import { adoptRow, changedColumns, readValue } from './run-read';
import { claimedColumns, mergedRunSql, OPEN_ITEM_COLUMNS, stampEndedAt, stampWaitSince } from '../run-state';
import { rows } from '../database/raw-query';
import { addOutcomeChange, lockOutcome } from '../kept-figures/run-outcome';
import { keepRequirementsOf, releaseRun, type ReleaseChange } from './run-release';
import { claimedRow, waitingRow } from './run-new-rows';
import { conditionalRunUpdate } from './conditional-write';
import { RunOpenItems } from './run-open-items';
import { RunRecords } from './run-records';
import { RunRemoval } from './run-removal';
import { transaction } from '../database/transaction';
import { touchBacklog } from '../backlog/rows/change-times';
import { pidAlive } from '../database/pid-alive';
import { childLines, children } from './subtasks/children';
import type { SubtaskLine } from './subtasks/line';
import { subtaskFingerprint } from './subtasks/fingerprint';
import { SubtaskOrders } from './subtasks/subtask-orders';
import { listDoneEpicsWithOpenSubtasks } from './subtasks/open-epics';
import { listedRuns, type ListedRun } from './reads/listed-runs';
import { listByKeys, listRuns, taskStateRows, type TaskStateChipRow } from './reads/run-lists';
import { LiveHub } from '../../live/live.hub';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { isUniqueViolation, isWriteConflict, uniqueConstraintOf } from '../database/driver-errors';
import { runBusy } from '../commands/run-busy';
import { BacklogEntity } from '../backlog/backlog.entities';
import { RunEntity } from '../entities';
import type { LastPassFailure } from '../../contract/views/run-summary';

/** The unique constraint of `runs.key`: a start that breaks it lost the race for the key. */
const RUN_KEY_CONSTRAINT = 'UQ_5ea9cda5f88a328ec492cbbe82d';

/** The try lost to another writer, as a conditional update does: it goes again. */
const LOST = Symbol('lost');
/** The try found the run's backlog paused: it wrote nothing. */
const REFUSED = Symbol('refused');

/** Whether the run's backlog lets it change: a run with no backlog does, a backlog that is gone does not pause it. */
async function backlogOpen(manager: EntityManager, run: RunEntity): Promise<boolean> {
  if (run.backlogId === null) return true;
  const backlog = await manager.getRepository(BacklogEntity).findOne({ where: { id: run.backlogId } });
  return !backlog?.paused;
}

@Injectable()
export class RunRepository {
  private readonly changes = new KeyedQueue({ owner: 'RunRepository.changes' });
  private readonly records: RunRecords;

  constructor(
    private readonly config: AppConfig,
    private readonly clock: Clock,
    @InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly openItems: RunOpenItems,
    private readonly subtaskOrders: SubtaskOrders,
    private readonly removal: RunRemoval,
    @Optional() private readonly live?: LiveHub,
  ) {
    this.records = new RunRecords(
      runs,
      (key, apply) => this.changes.run(key, () => this.write(key, apply, true)),
      live,
    );
    this.recordStartWait = this.records.recordStartWait.bind(this.records);
  }

  /** The queued writes end before the database closes, and a later write is refused. */
  async onModuleDestroy(): Promise<void> {
    await this.changes.close();
  }

  async findRun(key: string): Promise<RunEntity | null> {
    return this.runs.findOne({ where: { key } });
  }

  async findById(id: number): Promise<RunEntity | null> {
    return this.runs.findOne({ where: { id } });
  }

  /** The subtask lines of each of the epics, read in one statement, in the task order of each epic's `subtasks` document. */
  async children(epicIds: readonly number[]): Promise<Map<number, SubtaskLine[]>> {
    return children(this.runs, this.subtaskOrders, epicIds);
  }

  /** The subtask lines of one epic, in the task order of its `subtasks` document. */
  async childLines(epic: Pick<RunEntity, 'id'>): Promise<SubtaskLine[]> {
    return childLines(this.runs, this.subtaskOrders, epic);
  }

  /** The whole rows of one epic's subtasks, in the order of `childLines`: the lines first, then each row by its key. */
  async childRuns(epic: Pick<RunEntity, 'id'>): Promise<RunEntity[]> {
    const lines = await this.childLines(epic);
    const rows = new Map((await this.listByKeys(lines.map((line) => line.key))).map((row) => [row.key, row]));
    return lines.flatMap((line) => rows.get(line.key) ?? []);
  }

  /** The rows of one epic's subtasks without their briefs, in the order of `childLines`. */
  async listedChildRuns(epic: Pick<RunEntity, 'id'>): Promise<ListedRun[]> {
    const lines = await this.childLines(epic);
    if (lines.length === 0) {
      return [];
    }
    const rows = new Map((await this.listedRuns({ key: In(lines.map((line) => line.key)) })).map((row) => [row.key, row]));
    return lines.flatMap((line) => rows.get(line.key) ?? []);
  }

  /** The runs with these ids, in the order of `ids`, with only what a task chip shows, in one statement. */
  async taskStateRows(ids: readonly number[]): Promise<TaskStateChipRow[]> {
    return taskStateRows(this.runs, ids);
  }

  /** The key, revision and state of every subtask of a run: what a pass of the parent sees. */
  async subtaskFingerprint(parent: RunEntity): Promise<string> {
    return subtaskFingerprint(this.runs, this.subtaskOrders, parent);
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
    return this.changes.run(key, async () => (await this.write(key, apply, false)) as RunEntity);
  }

  /**
   * `change` for a run of a backlog: the same write, except that a paused backlog changes nothing. The paused flag is
   * read in the transaction that reads the run, so a pause that lands before the write is always seen, and one that
   * lands later waits for it. Returns null, with nothing written, when the backlog is paused.
   */
  changeUnlessBacklogPaused(key: string, apply: (run: RunEntity) => void): Promise<RunEntity | null> {
    return this.changes.run(key, () => this.write(key, apply, false, backlogOpen));
  }

  /**
   * The write of `change`, with the state its open items give. Each try is one transaction: the read, the conditional
   * update and the state. A try that lost, or whose read another process wrote under, goes again on the row as it is
   * now. Quiet: no update time and no notice, and a run that is gone changes nothing. A try whose `admit` refuses the
   * run, read as it is in the transaction, writes nothing and gives null.
   */
  private async write(
    key: string,
    apply: (run: RunEntity) => void,
    quiet: boolean,
    admit?: (manager: EntityManager, run: RunEntity) => Promise<boolean>,
  ): Promise<RunEntity | null> {
    const seen = { columns: [] as string[] };
    for (let tries = 0; tries < 3; tries++) {
      const done = await this.attempt(key, apply, quiet, seen, admit).catch((error: unknown): typeof LOST => {
        if (isWriteConflict(error)) return LOST;
        throw error;
      });
      if (done === LOST) continue;
      if (done === REFUSED) return null;
      if (done?.changed && !quiet) this.live?.changed({ kind: 'run', key, columns: seen.columns });
      return done?.run ?? null;
    }
    throw new SwarmloopError(
      `${key}: ${seen.columns.join(', ')} changed under every one of three tries; nothing was written`,
    );
  }

  private attempt(
    key: string,
    apply: (run: RunEntity) => void,
    quiet: boolean,
    seen: { columns: string[] },
    admit?: (manager: EntityManager, run: RunEntity) => Promise<boolean>,
  ): Promise<{ run: RunEntity; changed: boolean } | typeof LOST | typeof REFUSED | null> {
    return transaction(this.dataSource, async (manager) => {
      const gone = () => new SwarmloopError(`${key}: the run is gone; nothing was written`);
      const runs = manager.getRepository(RunEntity);
      const run = await runs.findOne({ where: { key } });
      if (!run) {
        if (quiet) return null;
        throw gone();
      }
      if (admit && !(await admit(manager, run))) return REFUSED;
      apply(run);
      stampWaitSince(run, this.clock.iso());
      stampEndedAt(run, this.clock.iso());
      const changed = changedColumns(run);
      seen.columns = Object.keys(changed);
      const updatedAt = this.clock.iso();
      const extra = quiet ? {} : { updatedAt };
      if (seen.columns.length > 0) {
        if (!(await conditionalRunUpdate(manager, run, changed, (column) => readValue(run, column), extra))) {
          return LOST;
        }
        if (!quiet) await touchBacklog(manager, run.backlogId, updatedAt);
      }
      const held = await this.openItems.hold(manager, { id: run.id });
      if (seen.columns.length === 0 && !held) return { run, changed: false };
      // The state the open items give is written in the same transaction: it is part of what changed.
      if (held) seen.columns = [...new Set([...seen.columns, ...OPEN_ITEM_COLUMNS])];
      const stored = await runs.findOneBy({ id: run.id });
      if (!stored) {
        if (quiet) return null;
        throw gone();
      }
      adoptRow(run, stored);
      return { run, changed: true };
    });
  }

  /** Sets or clears the failure of the run's last pass in a single statement, without a state change. */
  recordPassFailure(key: string, failure: LastPassFailure | null): Promise<void> {
    return this.records.recordPassFailure(key, failure);
  }

  /** Stores the title in a single statement and tells the dashboard. */
  recordTitle(run: RunEntity, title: string): Promise<void> {
    return this.records.recordTitle(run, title);
  }

  async findSubtask(parent: RunEntity, taskId: string): Promise<RunEntity | null> {
    return this.runs.findOne({ where: { parentRunId: parent.id, taskId } });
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

  async openWaiting(key: string, targetPath: string): Promise<RunEntity> {
    return this.insertRun(this.newWaitingRun(key, targetPath));
  }

  async begin(key: string, step: string): Promise<RunEntity> {
    return this.claim(key, step);
  }

  /** Takes the run for a step with one conditional write. The loser of a race gets `already running`. */
  async claim(key: string, step: string): Promise<RunEntity> {
    for (let tries = 0; tries < 2; tries++) {
      const existing = await this.findRun(key);
      if (!existing) {
        return this.insertClaimed(key, step);
      }
      if (this.held(existing)) {
        break;
      }
      const runtime = agentFor(this.config.env, existing, 'implement').runtime;
      const now = this.clock.iso();
      const columns = {
        ...claimedColumns(step, randomUUID()),
        runtime,
        stepStartedAt: now,
        updatedAt: now,
        revision: () => 'revision + 1',
      };
      const claimed = await transaction(this.dataSource, async (manager) => {
        const before = await lockOutcome(manager, existing.id);
        const result = await manager
          .getRepository(RunEntity)
          .createQueryBuilder()
          .update()
          .set(columns)
          .where('key = :key AND revision = :revision', { key, revision: existing.revision })
          .execute();
        if (result.affected) {
          await touchBacklog(manager, existing.backlogId, now);
          if (before) await addOutcomeChange(manager, existing.id, before);
        }
        return result;
      });
      if (claimed.affected) {
        // Only the winner touches the live spend; a loser must not disturb the run it lost to.
        this.live?.clearSpend(key);
        const claimedRun = await this.runs.findOneByOrFail({ key });
        this.notify(key, Object.keys(columns));
        return claimedRun;
      }
    }
    throw runBusy(key);
  }

  /**
   * Gives the run back after a hold that stored no visit, if it is still the holder's.
   * Another writer that took the run in between keeps it. Either way the row in the database is returned.
   */
  async release(run: RunEntity, change: ReleaseChange): Promise<RunEntity> {
    const deps = {
      dataSource: this.dataSource,
      runs: this.runs,
      clock: this.clock,
      openItems: this.openItems,
      notify: (key: string, columns: readonly string[]) => this.notify(key, columns),
    };
    return releaseRun(deps, run, change);
  }

  /** The ids of the merged runs that have no requirements stored, oldest first. */
  async mergedWithoutRequirements(): Promise<number[]> {
    const found = await rows<{ id: number }>(
      this.dataSource,
      `SELECT r.id AS id FROM runs r WHERE ${mergedRunSql('r')} AND r.requirements_total IS NULL ORDER BY r.id`,
    );
    return found.map(({ id }) => id);
  }

  /** Stores the requirements of a merged run that has none and adds them to its kept figures; false when it has them. */
  keepRequirements(runId: number, fact: { met: number; total: number }): Promise<boolean> {
    return keepRequirementsOf(this.dataSource, runId, fact);
  }

  private async insertClaimed(key: string, step: string): Promise<RunEntity> {
    const created = claimedRow((row) => this.runs.create(row), this.config, this.clock, key, step, randomUUID());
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
    await transaction(this.dataSource, async (manager) => {
      await manager.getRepository(RunEntity).save(run);
      await touchBacklog(manager, run.backlogId, run.updatedAt);
    });
    adoptRow(run, await this.runs.findOneByOrFail({ id: run.id }));
    this.live?.changed({ kind: 'run', key: run.key, columns: Object.keys(run) });
    return run;
  }

  /** Tells the dashboard about a write that bypassed `change`; unless the writer names its columns, any column may have changed. */
  notify(key: string, columns: readonly string[] = this.allColumns()): void {
    this.live?.changed({ kind: 'run', key, columns });
  }

  private allColumns(): string[] {
    return this.dataSource.getMetadata(RunEntity).columns.map((column) => column.propertyName);
  }

  /** Stores what an agent start of a running run waits for, without a revision. Tells the dashboard when written. */
  readonly recordStartWait: RunRecords['recordStartWait'];

  /** Raises the generation by one in a single statement, so a restart cannot count the same command twice. */
  bumpGeneration(key: string): Promise<void> {
    return this.records.bumpGeneration(key);
  }

  /** Marks the worktrees of a run as removed by retention, in a single statement. */
  markWorkspaceRemoved(key: string): Promise<void> {
    return this.records.markWorkspaceRemoved(key);
  }

  /** A run that comes back to work has files again, so its next retention clean is due. */
  clearWorkspaceRemoved(key: string): Promise<void> {
    return this.records.clearWorkspaceRemoved(key);
  }

  /** The runs that match `where`, newest first; an array of filters matches a run that fits any of them. */
  async listRuns(where?: FindOptionsWhere<RunEntity> | FindOptionsWhere<RunEntity>[]): Promise<RunEntity[]> {
    return listRuns(this.runs, where);
  }

  /** The runs that match `where`, newest first, with the head of the prompt and not the prompt: what a list shows. */
  async listedRuns(where?: FindOptionsWhere<RunEntity> | FindOptionsWhere<RunEntity>[]): Promise<ListedRun[]> {
    return listedRuns(this.runs, where);
  }

  /** The runs with these keys, newest first within each chunk of keys. */
  async listByKeys(keys: readonly string[]): Promise<RunEntity[]> {
    return listByKeys(this.runs, keys);
  }

  /** The merged or closed epics that still have a subtask to close: one not done, or one done whose workspace is not freed. Newest first. */
  async listDoneEpicsWithOpenSubtasks(): Promise<RunEntity[]> {
    return listDoneEpicsWithOpenSubtasks(this.runs);
  }

  /** Drop this run's rows and the files swarmloop stored for it. The worktrees, agent state and /tmp folders go through RunFolders. */
  async remove(run: RunEntity): Promise<void> {
    await this.removal.remove(run);
  }

  held(run: RunEntity): boolean {
    return (
      run.status === 'running' &&
      (pidAlive(run.ownerPid) || (run.ownerInstance === SERVER_INSTANCE && run.activeAttempt !== null))
    );
  }
}
