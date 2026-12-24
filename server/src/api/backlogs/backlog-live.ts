import { Injectable } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import type { LiveBacklog } from '../../contract/backlog/chat';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { MERGE_REQUEST } from '../../history/documents/merge-request-blocks';
import { emptyChange } from '../../live/change';
import type { BacklogChange, LiveChange } from '../../live/change';
import { LiveHub } from '../../live/live.hub';
import { BacklogQueries } from '../../pipeline/backlog/queries';
import { INSTRUCTIONS_PREFIX } from '../run-view/flow/brief';
import { BacklogBriefs } from './backlog-briefs';

/** What one batch window heard: the run changes and the backlog changes. */
interface Batch {
  changes: LiveChange[];
  backlogChanges: BacklogChange[];
}

/** What the run changes of one backlog touched: the tasks whose row they redo and the runs whose brief they redo. */
interface Touched {
  slugs: Set<string>;
  /** The tasks a merge-request document change touched, whose merge requests are read again. */
  mergeSlugs: Set<string>;
  /** The run keys of the subtasks that changed, by the slug of their epic task. */
  subtasks: Map<string, Set<string>>;
  briefKeys: Set<string>;
}

/** The writes of one backlog in a batch as one change. */
function joined(changes: BacklogChange[]): BacklogChange {
  const all = emptyChange(changes[0].backlog);
  for (const change of changes) {
    all.own ||= change.own;
    all.mergeMode ||= change.mergeMode;
    all.requirements ||= change.requirements;
    all.decisions += change.decisions;
    all.events += change.events;
    all.tasks.push(...change.tasks);
    all.descriptions.push(...change.descriptions);
    all.removedTasks.push(...change.removedTasks);
    all.milestones.push(...change.milestones);
  }
  return all;
}

const BRIEF_COLUMNS = ['prompt', 'title', 'status', 'state', 'stateReason'];

/** Whether a run change can move what a task row shows of its run: its state, step, cost, time, merge requests or subtasks. */
function touchesRow(change: LiveChange): boolean {
  if (change.kind === 'removed') return false;
  return change.kind !== 'document' || change.document === MERGE_REQUEST;
}

/** Whether a run change can move the brief of its run: its title, prompt or state columns (a planned run's brief differs from a started one's), or an instruction document. */
function touchesBrief(change: LiveChange): boolean {
  if (change.kind === 'run') return BRIEF_COLUMNS.some((column) => change.columns.includes(column));
  return change.kind === 'document' && change.document.startsWith(INSTRUCTIONS_PREFIX);
}

/** Works out the one `backlog` event of each backlog a batch of changes touched: its changed items and its summary. */
@Injectable()
export class BacklogLive implements OnModuleDestroy {
  /** The merge requests of the last row built for each task run, by backlog name; one batch is worked out at a time. */
  private readonly known = new Map<string, Map<string, string[]>>();
  /** The runs whose merge requests changed while a row was being built; what that build remembers of them is dropped. */
  private readonly changedWhileBuilding = new Set<string>();
  /** The task order last sent for each backlog name; a write that can move it drops it. */
  private readonly orders = new Map<string, string[]>();
  /** Whether an order was dropped while a part was being built; what that build sent is then not kept. */
  private orderDroppedWhileBuilding = false;
  private readonly stops: (() => void)[];

  constructor(
    private readonly queries: BacklogQueries,
    private readonly backlogs: BacklogRepository,
    private readonly briefs: BacklogBriefs,
    hub: LiveHub,
  ) {
    // The memory hears every change from the hub itself, whether or not a socket is connected.
    this.stops = [
      hub.onChanged((change) => {
        if (change.kind === 'document' && change.document === MERGE_REQUEST) this.forget(change.key);
        // A removed task run writes no backlog change, yet takes a task away.
        if (change.kind === 'removed') this.dropOrders(null);
      }),
      hub.onBacklogChanged((change) => {
        if (change.tasks.length > 0 || change.removedTasks.length > 0 || change.milestones.length > 0)
          this.dropOrders(change.backlog);
      }),
    ];
  }

  onModuleDestroy(): void {
    for (const stop of this.stops) stop();
  }

  /** One event per backlog the batch wrote to or whose task runs it changed; none for a batch that touched no backlog. */
  async parts(batch: Batch): Promise<LiveBacklog[]> {
    const written = new Map<string, BacklogChange[]>();
    for (const change of batch.backlogChanges)
      written.set(change.backlog, [...(written.get(change.backlog) ?? []), change]);
    const touched = await this.touchedTasks(batch.changes);
    const events: LiveBacklog[] = [];
    for (const name of new Set([...written.keys(), ...touched.keys()])) {
      const event = await this.eventOf(name, written.get(name), touched.get(name));
      if (event !== null) events.push(event);
    }
    return events;
  }

  private async eventOf(name: string, writes?: BacklogChange[], runs?: Touched): Promise<LiveBacklog | null> {
    const change = writes ? joined(writes) : emptyChange(name);
    // A write's own tasks and the tasks a merge-request document changed read their merge requests again.
    const reread = change.mergeMode
      ? 'all'
      : new Set([...change.tasks, ...change.descriptions, ...(runs?.mergeSlugs ?? [])]);
    const slugs = new Set([...change.tasks, ...(runs?.slugs ?? [])]);
    change.tasks = [...slugs];
    const known = this.known.get(name) ?? new Map<string, string[]>();
    this.known.set(name, known);
    this.changedWhileBuilding.clear();
    this.orderDroppedWhileBuilding = false;
    const [items, summaries] = await Promise.all([
      this.queries.itemsPart(change, { known, reread, order: this.orders.get(name) }, runs?.subtasks),
      this.queries.summaryChange(name),
    ]);
    for (const key of this.changedWhileBuilding) known.delete(key);
    if (!this.orderDroppedWhileBuilding) this.orders.set(name, items.tasks.order);
    if (summaries === null) return null;
    const briefKeys = new Set(runs?.briefKeys);
    for (const task of items.tasks.changed) if (change.descriptions.includes(task.slug)) briefKeys.add(task.key);
    for (const key of briefKeys) {
      const brief = await this.briefs.of(key, name);
      if (brief !== null) items.briefs[key] = brief;
    }
    return { backlog: name, items, summaries };
  }

  /** Drops what is remembered of a run's merge requests, so its next row reads them again. */
  private forget(key: string): void {
    this.changedWhileBuilding.add(key);
    for (const known of this.known.values()) known.delete(key);
  }

  /** Drops the order last sent of one backlog, or of every backlog, so its next part reads the task order again. */
  private dropOrders(backlog: string | null): void {
    this.orderDroppedWhileBuilding = true;
    if (backlog === null) this.orders.clear();
    else this.orders.delete(backlog);
  }

  /** The tasks, by backlog name, whose run (or whose epic's subtask run) a change of the batch touched. */
  private async touchedTasks(changes: LiveChange[]): Promise<Map<string, Touched>> {
    const owners = await this.backlogs.taskKeysOf([...new Set(changes.map((change) => change.key))]);
    const labels = await this.backlogs.labelsFor([...new Set(owners.values())]);
    const touched = new Map<string, Touched>();
    for (const change of changes) {
      const key = owners.get(change.key);
      const label = key === undefined ? undefined : labels.get(key);
      if (key === undefined || label?.task === undefined) continue;
      const row = touchesRow(change);
      const brief = touchesBrief(change) && key === change.key;
      if (!row && !brief) continue;
      const entry = touched.get(label.name) ?? {
        slugs: new Set<string>(),
        mergeSlugs: new Set<string>(),
        subtasks: new Map<string, Set<string>>(),
        briefKeys: new Set<string>(),
      };
      touched.set(label.name, entry);
      if (row) entry.slugs.add(label.task);
      if (row && key !== change.key)
        entry.subtasks.set(label.task, new Set([...(entry.subtasks.get(label.task) ?? []), change.key]));
      if (change.kind === 'document' && change.document === MERGE_REQUEST) entry.mergeSlugs.add(label.task);
      if (brief) entry.briefKeys.add(key);
    }
    return touched;
  }
}
