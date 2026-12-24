import type { EntityManager, FindOptionsWhere } from 'typeorm';
import { In } from 'typeorm';
import type { Clock } from '../../core/clock';
import type { BacklogEventKind, MergeMode, MilestoneStatus, RequirementStatus } from '../../contract/backlog/backlog';
import { normalizePhases } from '../../core/errors/pipeline-result';
import { FlowEntity, RunEntity } from '../entities';
import { conditionalUpdate } from '../runs/conditional-write';
import { dependencyLinks } from '../runs/dependencies/dependency-links';
import { RunDependencyEntity } from '../runs/dependencies/run-dependency.entity';
import { RunDependencyRepository } from '../runs/dependencies/run-dependency.repository';
import { insertedOnce } from '../database/transaction';
import { writeRunState } from '../run-state';
import {
  BacklogEntity,
  BacklogEventEntity,
  DecisionEntity,
  MilestoneEntity,
  RequirementEntity,
} from './backlog.entities';
import { messageWritersOn, type BacklogMessageRecord, type BacklogTurnRecord } from './rows/message-writers';
import { touchBacklog } from './rows/change-times';
import { saveRow } from './rows/save-row';
import { taskFilesKey } from './task-files-key';
import { TASK_RUN_COLUMNS } from './rows/task-run-columns';
import {
  isPlannedRun,
  plannedColumns,
  plannedReason,
  plannedWait,
  taskColumns,
  toTask,
  type BacklogTaskInput,
  type BacklogTaskRecord,
} from './task-rows';

export type { BacklogMessageRecord, BacklogTaskInput, BacklogTaskRecord, BacklogTurnRecord };

export type Facts = Record<string, string>;

export interface BacklogRecord {
  id?: number;
  name: string;
  owner: string;
  repositories: string[];
  mergeMode: MergeMode;
  paused: boolean;
  createdAt: string;
  /** When the backlog, one of its runs or one of its milestones last changed; the writes of those move it, never `saveBacklog`. */
  changedAt: string;
  /** When the newest message of its planner chat was written; null while there is none. */
  lastMessageAt: string | null;
}

/** What `saveBacklog` takes: the record without the change times, which only the writes that move them set. */
export type BacklogInput = Omit<BacklogRecord, 'changedAt' | 'lastMessageAt'>;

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
  deleteTask(id: number): Promise<void>;
  /** Moves the task's revision from the one a change read to the next; false when the task changed since. */
  claimTask(id: number, expectedRevision: number): Promise<boolean>;
  /**
   * A remake's check: true when the task still holds the revision read, its row then written to that same revision, so
   * the revision is left as it is and the row is locked to the end of the transaction; false and nothing written when
   * it moved.
   */
  holdTask(id: number, readRevision: number): Promise<boolean>;
  /** Writes the event once per key; false when the key was written before. */
  recordEvent(backlogId: number, key: string, kind: BacklogEventKind, facts: Facts): Promise<boolean>;
  /** Writes the message once per backlog and key; false when the key was written before. */
  addMessage(record: BacklogMessageRecord): Promise<boolean>;
  saveTurn(record: BacklogTurnRecord): Promise<BacklogTurnRecord>;
  findBacklog(name: string): Promise<BacklogRecord | null>;
  milestones(backlogId: number): Promise<MilestoneRecord[]>;
  requirements(backlogId: number): Promise<RequirementRecord[]>;
  tasks(backlogId: number): Promise<BacklogTaskRecord[]>;
  decisions(backlogId: number): Promise<DecisionRecord[]>;
}

export function toBacklog(row: BacklogEntity): BacklogRecord {
  return {
    ...row,
    repositories: JSON.parse(row.repositories) as string[],
    mergeMode: row.mergeMode as MergeMode,
    changedAt: row.changedAt ?? row.createdAt,
  };
}

/** The columns `saveBacklog` writes: the change times are left to `touchBacklog` and `noteMessage`, so a stale record never moves them back. */
function fromBacklog(
  record: BacklogInput & Partial<BacklogRecord>,
): Omit<BacklogEntity, 'changedAt' | 'lastMessageAt'> {
  // A record read earlier carries the times it read; they are never written back.
  const { changedAt: _changed, lastMessageAt: _message, ...fields } = record;
  return { id: record.id as number, ...fields, repositories: JSON.stringify(record.repositories) };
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

function dependencies(manager: EntityManager): RunDependencyRepository {
  return new RunDependencyRepository(manager.getRepository(RunDependencyEntity));
}

/** The slugs of the tasks each of the runs depends on, by run id: the dependency rows, not the unresolved refs. */
export async function dependencySlugs(
  manager: EntityManager,
  rows: Pick<RunEntity, 'id' | 'taskId'>[],
): Promise<Map<number, string[]>> {
  return slugsOf(manager, rows, await dependencies(manager).dependenciesOf(rows.map((row) => row.id)));
}

/** The slugs of the tasks each of the runs depends on through an edge the file chain made, by run id. */
async function chainedSlugs(
  manager: EntityManager,
  rows: Pick<RunEntity, 'id' | 'taskId'>[],
): Promise<Map<number, string[]>> {
  return slugsOf(manager, rows, await dependencies(manager).chainedOf(rows.map((row) => row.id)));
}

/** The task slug of each run id in `links`, looked up among `rows` and then in the store. */
async function slugsOf(
  manager: EntityManager,
  rows: Pick<RunEntity, 'id' | 'taskId'>[],
  links: Map<number, number[]>,
): Promise<Map<number, string[]>> {
  const slugs = new Map(rows.map((row) => [row.id, row.taskId as string]));
  const unknown = [...links.values()].flat().filter((id) => !slugs.has(id));
  if (unknown.length > 0) {
    for (const row of await manager.find(RunEntity, { select: { id: true, taskId: true }, where: { id: In(unknown) } }))
      slugs.set(row.id, row.taskId as string);
  }
  return new Map(rows.map((row) => [row.id, (links.get(row.id) ?? []).flatMap((id) => slugs.get(id) ?? [])]));
}

/** The tasks the run rows hold, each with the slugs of the tasks it depends on. */
export async function toTasks(manager: EntityManager, rows: RunEntity[]): Promise<BacklogTaskRecord[]> {
  const slugs = await dependencySlugs(manager, rows);
  const chained = await chainedSlugs(manager, rows);
  return rows.map((row) => toTask(row, slugs.get(row.id) ?? [], chained.get(row.id) ?? []));
}

/**
 * The tasks of a backlog in plan order, and the run row of each started task by its run key: its runs with a backlog.
 * `only` narrows them to some slugs or some milestones.
 */
export async function taskRunsOn(
  manager: EntityManager,
  backlogId: number,
  only: Pick<FindOptionsWhere<RunEntity>, 'id' | 'taskId' | 'milestoneId'> = {},
): Promise<{ tasks: BacklogTaskRecord[]; runs: Map<string, RunEntity> }> {
  const rows = await manager.find(RunEntity, {
    select: TASK_RUN_COLUMNS,
    where: { backlogId, ...only },
    order: { position: 'ASC', id: 'ASC' },
  });
  const tasks = await toTasks(manager, rows);
  const runs = new Map(
    tasks.flatMap((task, index) => (task.runKey === null ? [] : [[task.runKey, rows[index]] as const])),
  );
  return { tasks, runs };
}

/** The task of a backlog with this slug and its run row; null when the backlog holds none. */
export async function taskRunOn(
  manager: EntityManager,
  backlogId: number,
  slug: string,
): Promise<{ task: BacklogTaskRecord; run: RunEntity } | null> {
  const row = await manager.findOne(RunEntity, { select: TASK_RUN_COLUMNS, where: { backlogId, taskId: slug } });
  return row ? { task: (await toTasks(manager, [row]))[0], run: row } : null;
}

/** The tasks of a backlog in plan order: its runs with a backlog. */
export async function tasksOn(manager: EntityManager, backlogId: number): Promise<BacklogTaskRecord[]> {
  return (await taskRunsOn(manager, backlogId)).tasks;
}

/** The task of the run row with this id. */
async function taskOf(manager: EntityManager, id: number): Promise<BacklogTaskRecord> {
  return (await toTasks(manager, [await manager.findOneByOrFail(RunEntity, { id })]))[0];
}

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
    await manager.update(RunEntity, stored.id, {
      ...taskColumns(record, refs),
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

export function writersOn(manager: EntityManager, clock: Clock, plannedRun: PlannedRun): BacklogWriters {
  const milestones = async (backlogId: number) =>
    (await manager.find(MilestoneEntity, { where: { backlogId }, order: { number: 'ASC' } })).map(toMilestone);
  return {
    async saveBacklog(record) {
      const saved = await saveRow<BacklogEntity, 'changedAt' | 'lastMessageAt'>(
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
    async deleteTask(id) {
      await dependencies(manager).removeRun(id);
      await manager.delete(FlowEntity, { runId: id });
      await manager.delete(RunEntity, id);
    },
    claimTask(id, expectedRevision) {
      return conditionalUpdate(
        manager.getRepository(RunEntity),
        id,
        { taskRevision: expectedRevision + 1 },
        () => expectedRevision,
      );
    },
    holdTask(id, readRevision) {
      return conditionalUpdate(
        manager.getRepository(RunEntity),
        id,
        { taskRevision: readRevision },
        () => readRevision,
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
    async findBacklog(name) {
      const row = await manager.findOne(BacklogEntity, { where: { name } });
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
    async decisions(backlogId) {
      return manager.find(DecisionEntity, { where: { backlogId }, order: { id: 'ASC' } });
    },
  };
}
