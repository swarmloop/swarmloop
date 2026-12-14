import type { EntityManager } from 'typeorm';
import { RunEntity } from '../entities';
import { toTasks, type BacklogTaskRecord, type BacklogWriters, type DecisionRecord } from './writers';

/** What hears a task or a decision once the write that made it has committed. */
export interface TaskWriteListener {
  /** `before` is the stored task before the write; null when the task is new. */
  taskSaved(before: BacklogTaskRecord | null, after: BacklogTaskRecord): Promise<void>;
  taskDeleted(task: BacklogTaskRecord): Promise<void>;
  decisionAdded(record: DecisionRecord): Promise<void>;
}

type Delivery = (listener: TaskWriteListener) => Promise<void>;

/** What the writes of one transaction did, kept in order until the transaction commits. */
export class TaskWriteLog {
  private readonly keys = new Set<string>();
  private readonly deliveries: Delivery[] = [];

  /** The keys of the runs whose label a task write may have changed. */
  get touchedKeys(): ReadonlySet<string> {
    return this.keys;
  }

  saved(before: BacklogTaskRecord | null, after: BacklogTaskRecord): void {
    this.keys.add(after.key);
    this.deliveries.push((listener) => listener.taskSaved(before, after));
  }

  deleted(task: BacklogTaskRecord): void {
    this.keys.add(task.key);
    this.deliveries.push((listener) => listener.taskDeleted(task));
  }

  decided(record: DecisionRecord): void {
    this.deliveries.push((listener) => listener.decisionAdded(record));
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

/** The task and decision writes of `base`, each also noted in `log`: the one funnel every such write passes. */
export function touching(base: BacklogWriters, manager: EntityManager, log: TaskWriteLog): BacklogWriters {
  return {
    ...base,
    async saveTask(record) {
      const before = await storedTask(manager, record.id);
      const saved = await base.saveTask(record);
      log.saved(before, saved);
      return saved;
    },
    async deleteTask(id) {
      const before = await storedTask(manager, id);
      await base.deleteTask(id);
      if (before) log.deleted(before);
    },
    async addDecision(record) {
      const saved = await base.addDecision(record);
      log.decided(saved);
      return saved;
    },
  };
}
