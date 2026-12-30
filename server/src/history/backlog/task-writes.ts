import { In, type EntityManager } from 'typeorm';
import { emptyChange } from '../../live/change';
import type { BacklogChange } from '../../live/change';
import { RunEntity } from '../entities';
import { RunDependencyEntity } from '../runs/dependencies/run-dependency.entity';
import { RunDependencyRepository } from '../runs/dependencies/run-dependency.repository';
import { BacklogEntity, MilestoneEntity } from './backlog.entities';
import { toTasks } from './rows/task-reads';
import { deleteTaskRows } from './rows/task-removal';
import type { BacklogTaskRecord, BacklogWriters, DecisionRecord } from './writers';

/** What hears a task or a decision once the write that made it has committed. */
export interface TaskWriteListener {
  /** `before` is the stored task before the write; null when the task is new. */
  taskSaved(before: BacklogTaskRecord | null, after: BacklogTaskRecord): Promise<void>;
  taskDeleted(task: BacklogTaskRecord): Promise<void>;
  /** The lines one write ended, oldest first; a new line is heard by nobody. */
  decisionsEnded(records: DecisionRecord[]): Promise<void>;
}

type Delivery = (listener: TaskWriteListener) => Promise<void>;

/** What the writes of one transaction did, kept in order until the transaction commits. */
export class TaskWriteLog {
  private readonly keys = new Set<string>();
  private readonly deliveries: Delivery[] = [];
  private readonly written = new Map<number, BacklogChange>();

  /** The keys of the runs whose label a task write may have changed. */
  get touchedKeys(): ReadonlySet<string> {
    return this.keys;
  }

  /** What the transaction wrote, one change for each backlog it touched; none when it wrote nothing. */
  get changes(): BacklogChange[] {
    return [...this.written.values()];
  }

  /** The change of a backlog the transaction already wrote to; undefined before its first write. */
  existing(backlogId: number): BacklogChange | undefined {
    return this.written.get(backlogId);
  }

  /** The change of a backlog the transaction wrote to, made when the first write to it is noted. */
  of(backlogId: number, name: string): BacklogChange {
    let change = this.written.get(backlogId);
    if (!change) {
      change = emptyChange(name);
      this.written.set(backlogId, change);
    }
    return change;
  }

  saved(before: BacklogTaskRecord | null, after: BacklogTaskRecord): void {
    this.keys.add(after.key);
    this.deliveries.push((listener) => listener.taskSaved(before, after));
  }

  deleted(task: BacklogTaskRecord): void {
    this.keys.add(task.key);
    this.deliveries.push((listener) => listener.taskDeleted(task));
  }

  ended(records: DecisionRecord[]): void {
    this.deliveries.push((listener) => listener.decisionsEnded(records));
  }

  /** Tells the listener each write, one after another, in the order they were made. */
  async deliverTo(listener: TaskWriteListener): Promise<void> {
    for (const deliver of this.deliveries) await deliver(listener);
  }
}

/** The task a run row holds as stored now; null when there is no such row. */
async function storedTask(manager: EntityManager, id: number | undefined): Promise<BacklogTaskRecord | null> {
  const row = id === undefined ? null : await manager.findOne(RunEntity, { where: { id } });
  return row ? (await toTasks(manager, [row]))[0] : null;
}

/** The run rows that stand in `ids`, as the transaction stores them now. */
async function storedRuns(manager: EntityManager, ids: readonly number[]): Promise<RunEntity[]> {
  return ids.length === 0 ? [] : manager.find(RunEntity, { where: { id: In([...ids]) } });
}

/** The slugs of the tasks outside `ids` that wait for one of them now: the deletion of the runs takes their dependency away. */
async function dependentSlugs(manager: EntityManager, ids: readonly number[]): Promise<string[]> {
  const repository = new RunDependencyRepository(manager.getRepository(RunDependencyEntity));
  const waiting = [...(await repository.dependentsOf(ids)).values()].flat().filter((id) => !ids.includes(id));
  if (waiting.length === 0) return [];
  const rows = await manager.find(RunEntity, { where: { id: In(waiting) } });
  return rows.flatMap((row) => (row.taskId === null ? [] : [row.taskId]));
}

/** The name of the backlog with this id, as stored in the transaction. */
async function nameOf(manager: EntityManager, backlogId: number): Promise<string> {
  const row = await manager.findOne(BacklogEntity, { where: { id: backlogId } });
  return row?.name ?? String(backlogId);
}

/** The change of the backlog a write belongs to. */
async function changeOf(manager: EntityManager, log: TaskWriteLog, backlogId: number): Promise<BacklogChange> {
  return log.existing(backlogId) ?? log.of(backlogId, await nameOf(manager, backlogId));
}

/** Notes the numbers of the milestones with these ids in the change, once each. */
async function noteMilestones(
  manager: EntityManager,
  change: BacklogChange,
  ids: Array<number | null | undefined>,
): Promise<void> {
  for (const id of new Set(ids)) {
    if (id === null || id === undefined) continue;
    const milestone = await manager.findOne(MilestoneEntity, { where: { id } });
    if (milestone && !change.milestones.includes(milestone.number)) change.milestones.push(milestone.number);
  }
}

/**
 * The writes of `base`, each also noted in `log`: the one funnel every task, decision, milestone, requirement,
 * event and backlog write passes, and the one place the BacklogChange of a transaction is recorded.
 */
export function touching(base: BacklogWriters, manager: EntityManager, log: TaskWriteLog): BacklogWriters {
  return {
    ...base,
    async saveBacklog(record) {
      const before =
        record.id === undefined ? null : await manager.findOne(BacklogEntity, { where: { id: record.id } });
      const saved = await base.saveBacklog(record);
      const change = log.of(saved.id as number, saved.name);
      change.own = true;
      change.mergeMode ||= before === null || before.mergeMode !== saved.mergeMode;
      return saved;
    },
    async saveMilestone(record) {
      const saved = await base.saveMilestone(record);
      (await changeOf(manager, log, saved.backlogId)).milestones.push(saved.number);
      return saved;
    },
    async saveRequirement(record) {
      const saved = await base.saveRequirement(record);
      const milestone = await manager.findOne(MilestoneEntity, { where: { id: saved.milestoneId } });
      if (milestone) (await changeOf(manager, log, milestone.backlogId)).requirements = true;
      return saved;
    },
    async saveTask(record) {
      const before = await storedTask(manager, record.id);
      const saved = await base.saveTask(record);
      log.saved(before, saved);
      const change = await changeOf(manager, log, saved.backlogId);
      change.tasks.push(saved.slug);
      await noteMilestones(manager, change, [before?.milestoneId, saved.milestoneId]);
      if (before?.description !== saved.description) change.descriptions.push(saved.slug);
      return saved;
    },
    async writeNote(row, note, live) {
      const written = await base.writeNote(row, note, live);
      if (!written) return false;
      const change = log.of(row.backlogId as number, live.backlog);
      change.tasks.push(row.taskId as string);
      if (live.milestone !== null && !change.milestones.includes(live.milestone))
        change.milestones.push(live.milestone);
      return true;
    },
    async deleteTasks(ids) {
      // The rows are read once: the task records, the waiting tasks and the delete all take them from here.
      const runs = await storedRuns(manager, ids);
      const before = runs.length === 0 ? [] : await toTasks(manager, runs);
      const waiting = await dependentSlugs(manager, ids);
      await deleteTaskRows(manager, runs);
      for (const task of before) {
        log.deleted(task);
        const change = await changeOf(manager, log, task.backlogId);
        change.removedTasks.push(task.slug);
        change.tasks.push(...waiting.filter((slug) => !change.tasks.includes(slug)));
      }
      const [first] = before;
      if (first) {
        await noteMilestones(
          manager,
          await changeOf(manager, log, first.backlogId),
          before.map((task) => task.milestoneId),
        );
      }
    },
    async deleteMilestone(id) {
      const gone = await base.deleteMilestone(id);
      if (gone === null) return gone;
      const change = await changeOf(manager, log, gone.backlogId);
      if (!change.milestones.includes(gone.number)) change.milestones.push(gone.number);
      change.requirements = true;
      return gone;
    },
    async addDecision(record) {
      const saved = await base.addDecision(record);
      const change = await changeOf(manager, log, saved.backlogId);
      change.firstDecisionId ??= saved.id as number;
      return saved;
    },
    async endDecisions(backlogId, which, reason, at) {
      const ended = await base.endDecisions(backlogId, which, reason, at);
      if (ended.length > 0) {
        log.ended(ended);
        (await changeOf(manager, log, backlogId)).endedDecisionIds.push(...ended.map((line) => line.id as number));
      }
      return ended;
    },
    async recordEvent(backlogId, key, kind, facts) {
      const written = await base.recordEvent(backlogId, key, kind, facts);
      if (written) (await changeOf(manager, log, backlogId)).events += 1;
      return written;
    },
  };
}
