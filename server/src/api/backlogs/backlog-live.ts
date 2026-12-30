import { Injectable } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import type { BacklogItemsPart, LiveBacklog } from '../../contract/backlog/chat';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { TaskOwner } from '../../history/backlog/record-reads';
import type { BacklogRecord } from '../../history/backlog/writers';
import type { DocumentEntity, RunEntity } from '../../history/entities';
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
  /** The numbers of the milestones the touched tasks are in. */
  milestones: Set<number>;
}

/** The writes of one backlog in a batch as one change. */
function joined(changes: BacklogChange[]): BacklogChange {
  const all = emptyChange(changes[0].backlog);
  for (const change of changes) {
    all.own ||= change.own;
    all.mergeMode ||= change.mergeMode;
    all.requirements ||= change.requirements;
    if (change.firstDecisionId !== null)
      all.firstDecisionId = Math.min(all.firstDecisionId ?? change.firstDecisionId, change.firstDecisionId);
    all.endedDecisionIds.push(...change.endedDecisionIds);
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
  /** The instruction documents of the last brief built for each run key; a change of that run's instructions drops them. */
  private readonly instructions = new Map<string, DocumentEntity[]>();
  /** The runs whose instructions changed while a part was being built; what that build read of them is dropped. */
  private readonly instructionsChangedWhileBuilding = new Set<string>();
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
        if (change.kind === 'document' && change.document.startsWith(INSTRUCTIONS_PREFIX))
          this.forgetInstructions(change.key);
        // A removed task run writes no backlog change, yet takes a task away.
        if (change.kind === 'removed') {
          this.forgetInstructions(change.key);
          this.dropOrders(null);
        }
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
    const owners = await this.backlogs.taskOwnersOf([...new Set(batch.changes.map((change) => change.key))]);
    // The backlogs are read once for the whole batch, whatever number of events it makes.
    const backlogs = written.size > 0 || owners.size > 0 ? await this.backlogs.listBacklogs() : [];
    const listed = new Set(backlogs.map((backlog) => backlog.name));
    const touched = this.touchedTasks(batch.changes, owners, backlogs);
    const events: LiveBacklog[] = [];
    for (const name of new Set([...written.keys(), ...touched.keys()])) {
      if (!listed.has(name)) {
        events.push(this.removedEvent(name, backlogs));
        continue;
      }
      const event = await this.eventOf(name, backlogs, written.get(name), touched.get(name));
      if (event !== null) events.push(event);
    }
    return events;
  }

  /** The event of a backlog that is no longer listed, marked for deletion or deleted: the list drops its entry. What is remembered of the name goes, so a backlog taken under it later starts from nothing. */
  private removedEvent(name: string, backlogs: readonly BacklogRecord[]): LiveBacklog {
    this.known.delete(name);
    this.orders.delete(name);
    return {
      backlog: name,
      summaries: { changed: [], removed: [name], order: backlogs.map((backlog) => backlog.name) },
    };
  }

  private async eventOf(
    name: string,
    backlogs: readonly BacklogRecord[],
    writes?: BacklogChange[],
    runs?: Touched,
  ): Promise<LiveBacklog | null> {
    const change = writes ? joined(writes) : emptyChange(name);
    // A write's own tasks and the tasks a merge-request document changed read their merge requests again.
    const reread = change.mergeMode
      ? 'all'
      : new Set([...change.tasks, ...change.descriptions, ...(runs?.mergeSlugs ?? [])]);
    const slugs = new Set([...change.tasks, ...(runs?.slugs ?? [])]);
    change.tasks = [...slugs];
    change.milestones.push(...(runs?.milestones ?? []));
    const known = this.known.get(name) ?? new Map<string, string[]>();
    this.known.set(name, known);
    this.changedWhileBuilding.clear();
    this.instructionsChangedWhileBuilding.clear();
    this.orderDroppedWhileBuilding = false;
    const part = await this.queries.livePart(
      change,
      { known, reread, order: this.orders.get(name) },
      runs?.subtasks,
      backlogs,
    );
    for (const key of this.changedWhileBuilding) known.delete(key);
    if (part === null) return null;
    const { items, summaries } = part;
    if (!this.orderDroppedWhileBuilding) this.orders.set(name, items.tasks.order);
    const briefKeys = new Set(runs?.briefKeys);
    for (const task of items.tasks.changed) if (change.descriptions.includes(task.slug)) briefKeys.add(task.key);
    items.briefs = await this.briefsOf([...briefKeys], name, part.runs);
    return { backlog: name, items, summaries };
  }

  /** The briefs of the runs, read in one pass; the instructions read are remembered unless they changed meanwhile. */
  private async briefsOf(
    keys: readonly string[],
    name: string,
    runs: ReadonlyMap<string, RunEntity>,
  ): Promise<BacklogItemsPart['briefs']> {
    if (keys.length === 0) return {};
    const read = await this.briefs.ofRuns(keys, name, { runs, instructions: this.instructions });
    for (const [key, documents] of read.instructions)
      if (!this.instructionsChangedWhileBuilding.has(key)) this.instructions.set(key, documents);
    return Object.fromEntries(read.briefs);
  }

  /** Drops what is remembered of a run's merge requests, so its next row reads them again. */
  private forget(key: string): void {
    this.changedWhileBuilding.add(key);
    for (const known of this.known.values()) known.delete(key);
  }

  /** Drops the instructions remembered of a run, so its next brief reads them again. */
  private forgetInstructions(key: string): void {
    this.instructionsChangedWhileBuilding.add(key);
    this.instructions.delete(key);
  }

  /** Drops the order last sent of one backlog, or of every backlog, so its next part reads the task order again. */
  private dropOrders(backlog: string | null): void {
    this.orderDroppedWhileBuilding = true;
    if (backlog === null) this.orders.clear();
    else this.orders.delete(backlog);
  }

  /** The tasks, by backlog name, whose run (or whose epic's subtask run) a change of the batch touched. */
  private touchedTasks(
    changes: LiveChange[],
    owners: ReadonlyMap<string, TaskOwner>,
    backlogs: readonly BacklogRecord[],
  ): Map<string, Touched> {
    const names = new Map(backlogs.map((backlog) => [backlog.id, backlog.name]));
    const touched = new Map<string, Touched>();
    for (const change of changes) {
      const owner = owners.get(change.key);
      const name = owner === undefined ? undefined : names.get(owner.backlogId);
      if (owner === undefined || name === undefined) continue;
      const row = touchesRow(change);
      const brief = touchesBrief(change) && owner.runKey === change.key;
      if (!row && !brief) continue;
      const entry = touched.get(name) ?? {
        slugs: new Set<string>(),
        mergeSlugs: new Set<string>(),
        subtasks: new Map<string, Set<string>>(),
        briefKeys: new Set<string>(),
        milestones: new Set<number>(),
      };
      touched.set(name, entry);
      if (row) entry.slugs.add(owner.task);
      if (row && owner.milestone !== null) entry.milestones.add(owner.milestone);
      if (row && owner.runKey !== change.key)
        entry.subtasks.set(owner.task, new Set([...(entry.subtasks.get(owner.task) ?? []), change.key]));
      if (change.kind === 'document' && change.document === MERGE_REQUEST) entry.mergeSlugs.add(owner.task);
      if (brief) entry.briefKeys.add(owner.runKey);
    }
    return touched;
  }
}
