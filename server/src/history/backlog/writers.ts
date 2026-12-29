import type { EntityManager } from 'typeorm';
import { In } from 'typeorm';
import type { Clock } from '../../core/clock';
import type { BacklogEventKind, MergeMode, MilestoneStatus, RequirementStatus } from '../../contract/backlog/backlog';
import { normalizePhases } from '../../core/errors/pipeline-result';
import { FlowEntity, RunEntity } from '../entities';
import { conditionalUpdate } from '../runs/conditional-write';
import { dependencyLinks } from '../runs/dependencies/dependency-links';
import { insertedOnce } from '../database/transaction';
import { writeRunState } from '../run-state';
import {
  BacklogEntity,
  BacklogEventEntity,
  DecisionEntity,
  MilestoneEntity,
  RequirementEntity,
} from './backlog.entities';
import { moveSettledCount } from '../kept-figures/units/settled-counts';
import { rows } from '../database/raw-query';
import { messageWritersOn, type BacklogMessageRecord, type BacklogTurnRecord } from './rows/message-writers';
import { touchBacklog } from './rows/change-times';
import { saveRow } from './rows/save-row';
import { taskFilesKey } from './task-files-key';
import { deleteTaskRows } from './rows/task-removal';
import { dependencies, taskOf, taskRunsOn, tasksOn } from './rows/task-reads';
import {
  isPlannedRun,
  plannedColumns,
  plannedReason,
  plannedWait,
  taskColumns,
  type BacklogTaskInput,
  type BacklogTaskRecord,
} from './task-rows';

export type { BacklogMessageRecord, BacklogTaskInput, BacklogTaskRecord, BacklogTurnRecord };

export type Facts = Record<string, string>;

/** What the live change of a backlog carries for a note written to one of its tasks. */
export interface NoteLive {
  backlog: string;
  milestone: number | null;
}

export interface BacklogRecord {
  id?: number;
  name: string;
  owner: string;
  repositories: string[];
  /** The names of the read-only repositories; a name not in it is written. */
  readOnly: string[];
  mergeMode: MergeMode;
  paused: boolean;
  createdAt: string;
  /** When the backlog, one of its runs or one of its milestones last changed; the writes of those move it, never `saveBacklog`. */
  changedAt: string;
  /** When the newest message of its planner chat was written; null while there is none. */
  lastMessageAt: string | null;
}

/** What `saveBacklog` takes: the record without the change times, which only the writes that move them set; no readOnly means none. */
export type BacklogInput = Omit<BacklogRecord, 'changedAt' | 'lastMessageAt' | 'readOnly'> & { readOnly?: string[] };

export interface MilestoneRecord {
  id?: number;
  backlogId: number;
  number: number;
  title: string;
  goal: string;
  status: MilestoneStatus;
  /** The milestone whose acceptance starts this queued one. */
  queuedAfterId?: number | null;
  createdAt: string;
}

export interface RequirementRecord {
  id?: number;
  milestoneId: number;
  ref: string;
  text: string;
  status: RequirementStatus;
}

export interface DecisionRecord {
  id?: number;
  backlogId: number;
  text: string;
  who: string;
  createdAt: string;
}

export interface BacklogEventRecord {
  id: number;
  backlogId: number;
  eventKey: string;
  kind: BacklogEventKind;
  facts: Facts;
  turn: string | null;
  createdAt: string;
}

/** The writes of a backlog, and the reads its actions use; the same ones run alone or inside one transaction. */
export interface BacklogWriters {
  saveBacklog(record: BacklogInput): Promise<BacklogRecord>;
  saveMilestone(record: MilestoneRecord): Promise<MilestoneRecord>;
  saveRequirement(record: RequirementRecord): Promise<RequirementRecord>;
  saveTask(record: BacklogTaskInput): Promise<BacklogTaskRecord>;
  addDecision(record: DecisionRecord): Promise<DecisionRecord>;
  /** Deletes the tasks with their dependency rows, flows and settled counts, in a fixed number of statements. */
  deleteTasks(ids: readonly number[]): Promise<void>;
  /** Deletes the milestone and its requirements; the backlog and the number it had, or null when there was none. */
  deleteMilestone(id: number): Promise<{ backlogId: number; number: number } | null>;
  /** The next number of a new milestone of the backlog: one above the highest it ever gave, so a deleted number never returns. */
  claimMilestoneNumber(backlogId: number): Promise<number>;
  /** Moves every task from the revision a change read to the next in one write, or none of them when one changed since; the ids it moved. */
  claimTasks(claims: readonly { id: number; expectedRevision: number }[]): Promise<number[]>;
  /**
   * A check for every task in one write: each task still holds the revision read, its row then written to that same
   * revision, so the revision is left as it is and the rows are locked to the end of the transaction. The ids it held,
   * all of them or none (and nothing written) when one changed since.
   */
  holdTasks(claims: readonly { id: number; expectedRevision: number }[]): Promise<number[]>;
  /**
   * The scheduler's note for the task whose run row the caller read: one conditional write of the note and nothing else
   * of the task, that holds only while the row is as read (its revision, its status and the columns that carry the
   * note). False, with nothing written, when the task is skipped or merged, the row says the note already or the row
   * changed since. `live` is what the live change of the backlog carries: its name and the number of the task's milestone.
   */
  writeNote(row: RunEntity, note: string, live: NoteLive): Promise<boolean>;
  /** Writes the event once per key; false when the key was written before. */
  recordEvent(backlogId: number, key: string, kind: BacklogEventKind, facts: Facts): Promise<boolean>;
  /** Writes the message once per backlog and key; false when the key was written before. */
  addMessage(record: BacklogMessageRecord): Promise<boolean>;
  saveTurn(record: BacklogTurnRecord): Promise<BacklogTurnRecord>;
  /** The backlog by name; with `lock`, its row is locked to the end of the transaction, for a write built on what it holds. */
  findBacklog(name: string, lock?: boolean): Promise<BacklogRecord | null>;
  milestones(backlogId: number): Promise<MilestoneRecord[]>;
  requirements(backlogId: number): Promise<RequirementRecord[]>;
  tasks(backlogId: number): Promise<BacklogTaskRecord[]>;
  /** The tasks of a backlog with these ids, in plan order, each with its depends and chain edges; none read when no id is given. */
  tasksById(backlogId: number, ids: number[]): Promise<BacklogTaskRecord[]>;
  decisions(backlogId: number): Promise<DecisionRecord[]>;
}

export function toBacklog(row: BacklogEntity): BacklogRecord {
  return {
    ...row,
    repositories: JSON.parse(row.repositories) as string[],
    readOnly: JSON.parse(row.readOnly) as string[],
    mergeMode: row.mergeMode as MergeMode,
    changedAt: row.changedAt ?? row.createdAt,
  };
}

/** The columns `saveBacklog` writes: the change times are left to `touchBacklog` and `noteMessage`, so a stale record never moves them back. */
function fromBacklog(
  record: BacklogInput & Partial<BacklogRecord>,
): Omit<BacklogEntity, 'changedAt' | 'lastMessageAt' | 'deleting'> {
  // A record read earlier carries the times it read; they are never written back.
  const { changedAt: _changed, lastMessageAt: _message, ...fields } = record;
  return {
    id: record.id as number,
    ...fields,
    repositories: JSON.stringify(record.repositories),
    readOnly: JSON.stringify(record.readOnly ?? []),
  };
}

export function toMilestone(row: MilestoneEntity): MilestoneRecord {
  return { ...row, status: row.status as MilestoneStatus };
}

export function toRequirement(row: RequirementEntity): RequirementRecord {
  return { ...row, status: row.status as RequirementStatus };
}

export function toEvent(row: BacklogEventEntity): BacklogEventRecord {
  return { ...row, kind: row.kind as BacklogEventKind, facts: JSON.parse(row.facts) as Facts };
}

/** The planned run row of a new task, not stored yet: the key it is added under and the person who owns the backlog. */
export type PlannedRun = (key: string, startedBy: string | null) => RunEntity;

/** The key a new task's run is added under: `base`, or `base--2` and on when a run holds it. */
export async function freeKey(manager: EntityManager, base: string): Promise<string> {
  let key = base;
  for (let session = 2; await manager.existsBy(RunEntity, { key }); session += 1) key = `${base}--${session}`;
  return key;
}

/** The key of a task's run: the one the record names, else its slug and the time in base 36. */
async function keyOf(manager: EntityManager, clock: Clock, record: BacklogTaskInput): Promise<string> {
  return record.key ?? record.runKey ?? (await freeKey(manager, `${record.slug}-${clock.now().toString(36)}`));
}

/**
 * Stores a task as its run, found by the record's id, else by its key. A task with no run yet inserts its planned run
 * and notes its flow; a stored one updates the columns the task owns.
 */
async function saveTaskRun(
  manager: EntityManager,
  clock: Clock,
  plannedRun: PlannedRun,
  record: BacklogTaskInput,
): Promise<BacklogTaskRecord> {
  const siblings = await manager.find(RunEntity, { where: { backlogId: record.backlogId } });
  const refs = record.depends.filter((id) => !siblings.some((run) => run.taskId === id));
  const at = clock.iso();
  const key = record.id === undefined ? await keyOf(manager, clock, record) : '';
  const stored =
    record.id === undefined
      ? await manager.findOneBy(RunEntity, { key })
      : await manager.findOneByOrFail(RunEntity, { id: record.id });
  let run = stored;
  if (stored === null) {
    const owner = (await manager.findOneBy(BacklogEntity, { id: record.backlogId }))?.owner ?? null;
    run = Object.assign(plannedRun(key, owner), taskColumns(record, refs), plannedColumns(record), {
      createdAt: record.createdAt,
      attachmentsOwner: record.attachmentsOwner ?? taskFilesKey(record.backlogId),
    });
    writeRunState(run, { status: 'waiting', currentStep: 'requirements', reason: plannedReason(record.note), at });
    run = await manager.save(RunEntity, run);
    await moveSettledCount(manager, null, run);
    await touchBacklog(manager, run.backlogId, run.updatedAt);
    await manager.insert(FlowEntity, {
      runId: run.id,
      phases: JSON.stringify(normalizePhases()),
      fromStep: null,
      cause: null,
      createdAt: at,
    });
    siblings.push(run);
  } else {
    const planned = isPlannedRun(stored);
    const columns = taskColumns(record, refs);
    await moveSettledCount(manager, stored, { ...stored, ...columns });
    await manager.update(RunEntity, stored.id, {
      ...columns,
      ...plannedColumns(record, stored),
      ...(planned ? plannedWait(stored, record.note, at) : { taskNote: record.note }),
    });
  }
  const links = dependencyLinks(run!.id, record.depends, siblings);
  // A slug stays the chain's only while the record still lists it among its depends.
  const chained = dependencyLinks(
    run!.id,
    (record.chained ?? []).filter((slug) => record.depends.includes(slug)),
    siblings,
  );
  await dependencies(manager).replace(
    run!.id,
    links.map((link) => link.dependsOnRunId),
    chained.map((link) => link.dependsOnRunId),
  );
  return taskOf(manager, run!.id);
}

/**
 * Writes `next` as the revision of every task in one statement, only while all of them are still at the revision they
 * were read at, and gives the ids it wrote: all of them, or none when one changed since.
 */
async function revisionWrite(
  manager: EntityManager,
  claims: readonly { id: number; expectedRevision: number }[],
  next: string,
): Promise<number[]> {
  if (claims.length === 0) return [];
  const moved = await rows<{ id: number }>(
    manager,
    `WITH claim(id, revision) AS (VALUES ${claims.map((_, index) => `(CAST(:id${index} AS integer), CAST(:revision${index} AS integer))`).join(', ')})
     UPDATE runs SET task_revision = ${next} FROM claim
     WHERE runs.id = claim.id AND runs.task_revision = claim.revision
       AND (SELECT COUNT(*) FROM runs held JOIN claim ON held.id = claim.id AND held.task_revision = claim.revision) = :count
     RETURNING runs.id`,
    {
      count: claims.length,
      ...Object.fromEntries(
        claims.flatMap((claim, index) => [
          [`id${index}`, claim.id],
          [`revision${index}`, claim.expectedRevision],
        ]),
      ),
    },
  );
  return moved.map((row) => Number(row.id));
}

export function writersOn(manager: EntityManager, clock: Clock, plannedRun: PlannedRun): BacklogWriters {
  const milestones = async (backlogId: number) =>
    (await manager.find(MilestoneEntity, { where: { backlogId }, order: { number: 'ASC' } })).map(toMilestone);
  return {
    async saveBacklog(record) {
      const saved = await saveRow<BacklogEntity, 'changedAt' | 'lastMessageAt' | 'deleting'>(
        manager,
        BacklogEntity,
        fromBacklog(record),
      );
      // A new backlog starts changed when it was created.
      if (!record.id) await touchBacklog(manager, saved.id, record.createdAt);
      return toBacklog(await manager.findOneByOrFail(BacklogEntity, { id: saved.id }));
    },
    async saveMilestone(record) {
      const saved = await saveRow(manager, MilestoneEntity, {
        ...record,
        queuedAfterId: record.queuedAfterId ?? null,
        id: record.id as number,
      });
      if (!record.id) await touchBacklog(manager, record.backlogId, record.createdAt);
      return toMilestone(saved);
    },
    async saveRequirement(record) {
      return toRequirement(await saveRow(manager, RequirementEntity, { ...record, id: record.id as number }));
    },
    saveTask(record) {
      return saveTaskRun(manager, clock, plannedRun, record);
    },
    async addDecision(record) {
      return saveRow(manager, DecisionEntity, { ...record, id: record.id as number });
    },
    async deleteTasks(ids) {
      if (ids.length === 0) return;
      await deleteTaskRows(manager, await manager.find(RunEntity, { where: { id: In([...ids]) } }));
    },
    async deleteMilestone(id) {
      await manager.delete(RequirementEntity, { milestoneId: id });
      const [gone] = await rows<{ backlog_id: string; number: string }>(
        manager,
        'DELETE FROM backlog_milestones WHERE id = :id RETURNING backlog_id, number',
        { id },
      );
      return gone ? { backlogId: Number(gone.backlog_id), number: Number(gone.number) } : null;
    },
    async claimMilestoneNumber(backlogId) {
      const [claimed] = await rows<{ last_milestone_number: string }>(
        manager,
        `UPDATE backlogs SET last_milestone_number = GREATEST(last_milestone_number,
           (SELECT COALESCE(MAX(number), 0) FROM backlog_milestones WHERE backlog_id = :id)) + 1
         WHERE id = :id RETURNING last_milestone_number`,
        { id: backlogId },
      );
      return Number(claimed.last_milestone_number);
    },
    claimTasks(claims) {
      return revisionWrite(manager, claims, 'runs.task_revision + 1');
    },
    holdTasks(claims) {
      return revisionWrite(manager, claims, 'runs.task_revision');
    },
    writeNote(row, note) {
      if (row.taskStatus === 'skipped' || row.taskStatus === 'merged') return Promise.resolve(false);
      const columns = isPlannedRun(row) ? plannedWait(row, note, clock.iso()) : { taskNote: note };
      if (Object.keys(columns).length === 0) return Promise.resolve(false);
      // The columns it writes and the revision and status it keeps are the ones it reads: it is the row the caller
      // read, or nothing is written.
      const kept = { taskRevision: row.taskRevision, taskStatus: row.taskStatus };
      return conditionalUpdate(
        manager.getRepository(RunEntity),
        row.id,
        { ...columns, ...kept },
        (column) => row[column as keyof RunEntity],
      );
    },
    async recordEvent(backlogId, key, kind, facts) {
      return insertedOnce(manager, (inner) =>
        inner.insert(BacklogEventEntity, {
          backlogId,
          eventKey: key,
          kind,
          facts: JSON.stringify(facts),
          turn: null,
          createdAt: clock.iso(),
        }),
      );
    },
    ...messageWritersOn(manager),
    async findBacklog(name, lock) {
      const row = await manager.findOne(BacklogEntity, {
        where: { name, deleting: false },
        lock: lock ? { mode: 'pessimistic_write' } : undefined,
      });
      return row ? toBacklog(row) : null;
    },
    milestones,
    async requirements(backlogId) {
      const owned = await milestones(backlogId);
      if (owned.length === 0) return [];
      const rows = await manager.find(RequirementEntity, {
        where: { milestoneId: In(owned.map((milestone) => milestone.id as number)) },
        order: { id: 'ASC' },
      });
      return rows.map(toRequirement);
    },
    tasks(backlogId) {
      return tasksOn(manager, backlogId);
    },
    async tasksById(backlogId, ids) {
      return ids.length === 0 ? [] : (await taskRunsOn(manager, backlogId, { id: In(ids) })).tasks;
    },
    async decisions(backlogId) {
      return manager.find(DecisionEntity, { where: { backlogId }, order: { id: 'ASC' } });
    },
  };
}
