import type { EntityManager } from 'typeorm';
import { In } from 'typeorm';
import type { Clock } from '../../core/clock';
import type {
  BacklogEventKind,
  MergeMode,
  MilestoneStatus,
  RequirementStatus,
  TaskMadeBy,
} from '../../contract/backlog/backlog';
import type { AttachmentRef } from '../../contract/documents/attachments';
import type { SubtaskStatus } from '../../contract/steps/subtask';
import { conditionalUpdate } from '../runs/conditional-write';
import {
  BacklogEntity,
  BacklogEventEntity,
  BacklogTaskEntity,
  DecisionEntity,
  MilestoneEntity,
  RequirementEntity,
} from './backlog.entities';
import { messageWritersOn, type BacklogMessageRecord, type BacklogTurnRecord } from './message-writers';
import { saveRow } from './save-row';

export type { BacklogMessageRecord, BacklogTurnRecord };

export type Facts = Record<string, string>;

export interface BacklogRecord {
  id?: number;
  name: string;
  owner: string;
  repositories: string[];
  mergeMode: MergeMode;
  paused: boolean;
  createdAt: string;
}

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

export interface BacklogTaskRecord {
  id?: number;
  backlogId: number;
  milestoneId: number | null;
  slug: string;
  title: string;
  description: string;
  repositories: string[];
  covers: string[];
  depends: string[];
  files: string[];
  proof: string[];
  manual: boolean;
  fixesMain: string | null;
  status: SubtaskStatus;
  runKey: string | null;
  /** The files a person or the planner put on the task; they move into the run when it starts. */
  attachments: AttachmentRef[];
  /** What the scheduler says about the task, in words. */
  note: string;
  /** The owner asked to run the task now: it joins the scheduler whatever its milestone. */
  runNow: boolean;
  /** The owner said this task may merge, for a `manual` task or a backlog in mode `ok`. */
  mergeOk: boolean;
  merged: Record<string, string>;
  madeBy: TaskMadeBy;
  position: number;
  createdAt: string;
  /** How many changes by a person or the planner the task has had; set by the store, never by the caller. */
  revision?: number;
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
  saveBacklog(record: BacklogRecord): Promise<BacklogRecord>;
  saveMilestone(record: MilestoneRecord): Promise<MilestoneRecord>;
  saveRequirement(record: RequirementRecord): Promise<RequirementRecord>;
  saveTask(record: BacklogTaskRecord): Promise<BacklogTaskRecord>;
  addDecision(record: DecisionRecord): Promise<DecisionRecord>;
  deleteTask(id: number): Promise<void>;
  /** Moves the task's revision from the one a change read to the next; false when the task changed since. */
  claimTask(id: number, expectedRevision: number): Promise<boolean>;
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
  return { ...row, repositories: JSON.parse(row.repositories) as string[], mergeMode: row.mergeMode as MergeMode };
}

function fromBacklog(record: BacklogRecord): BacklogEntity {
  return { id: record.id as number, ...record, repositories: JSON.stringify(record.repositories) };
}

export function toMilestone(row: MilestoneEntity): MilestoneRecord {
  return { ...row, status: row.status as MilestoneStatus };
}

export function toRequirement(row: RequirementEntity): RequirementRecord {
  return { ...row, status: row.status as RequirementStatus };
}

/** A task row as a whole-row write returns it: the revision is the store's own and a write does not name it. */
type TaskRow = Omit<BacklogTaskEntity, 'revision'> & { revision?: number };

export function toTask(row: TaskRow): BacklogTaskRecord {
  return {
    ...row,
    repositories: JSON.parse(row.repositories) as string[],
    covers: JSON.parse(row.covers) as string[],
    depends: JSON.parse(row.depends) as string[],
    files: JSON.parse(row.files) as string[],
    proof: JSON.parse(row.proof) as string[],
    merged: JSON.parse(row.merged) as Record<string, string>,
    attachments: JSON.parse(row.attachments ?? '[]') as AttachmentRef[],
    status: row.status as SubtaskStatus,
    madeBy: row.madeBy as TaskMadeBy,
  };
}

/** The revision stays out of the row: only `claimTask` moves it, so a whole-row write never lowers it. */
function fromTask({ revision: _revision, ...record }: BacklogTaskRecord): Omit<BacklogTaskEntity, 'revision'> {
  return {
    ...record,
    id: record.id as number,
    repositories: JSON.stringify(record.repositories),
    covers: JSON.stringify(record.covers),
    depends: JSON.stringify(record.depends),
    files: JSON.stringify(record.files),
    proof: JSON.stringify(record.proof),
    merged: JSON.stringify(record.merged),
    attachments: JSON.stringify(record.attachments),
  };
}

export function toEvent(row: BacklogEventEntity): BacklogEventRecord {
  return { ...row, kind: row.kind as BacklogEventKind, facts: JSON.parse(row.facts) as Facts };
}

export function writersOn(manager: EntityManager, clock: Clock): BacklogWriters {
  const milestones = async (backlogId: number) =>
    (await manager.find(MilestoneEntity, { where: { backlogId }, order: { number: 'ASC' } })).map(toMilestone);
  return {
    async saveBacklog(record) {
      return toBacklog(await saveRow(manager, BacklogEntity, fromBacklog(record)));
    },
    async saveMilestone(record) {
      return toMilestone(
        await saveRow(manager, MilestoneEntity, {
          ...record,
          queuedAfterId: record.queuedAfterId ?? null,
          id: record.id as number,
        }),
      );
    },
    async saveRequirement(record) {
      return toRequirement(await saveRow(manager, RequirementEntity, { ...record, id: record.id as number }));
    },
    async saveTask(record) {
      const saved = toTask(await saveRow<BacklogTaskEntity, 'revision'>(manager, BacklogTaskEntity, fromTask(record)));
      return { ...saved, revision: record.revision ?? 0 };
    },
    async addDecision(record) {
      return saveRow(manager, DecisionEntity, { ...record, id: record.id as number });
    },
    async deleteTask(id) {
      await manager.delete(BacklogTaskEntity, id);
    },
    claimTask(id, expectedRevision) {
      return conditionalUpdate(
        manager.getRepository(BacklogTaskEntity),
        id,
        { revision: expectedRevision + 1 },
        () => expectedRevision,
      );
    },
    async recordEvent(backlogId, key, kind, facts) {
      try {
        await manager.insert(BacklogEventEntity, {
          backlogId,
          eventKey: key,
          kind,
          facts: JSON.stringify(facts),
          turn: null,
          createdAt: clock.iso(),
        });
      } catch (error) {
        if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') return false;
        throw error;
      }
      return true;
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
    async tasks(backlogId) {
      const rows = await manager.find(BacklogTaskEntity, {
        where: { backlogId },
        order: { position: 'ASC', id: 'ASC' },
      });
      return rows.map(toTask);
    },
    async decisions(backlogId) {
      return manager.find(DecisionEntity, { where: { backlogId }, order: { id: 'ASC' } });
    },
  };
}
