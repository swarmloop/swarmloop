import { NotFoundException } from '@nestjs/common';
import { In } from 'typeorm';
import { BACKLOG_EVENTS_SHOWN, type BacklogDecisionView, type BacklogSummary } from '../../contract/backlog/backlog';
import type { BacklogItemsPart } from '../../contract/backlog/chat';
import type { SubtaskStatus } from '../../contract/steps/subtask';
import type { ListChanges } from '../../contract/views/list-changes';
import type { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { BacklogRecord, BacklogTaskRecord, DecisionRecord, MilestoneRecord } from '../../history/backlog/writers';
import type { RunEntity } from '../../history/entities';
import type { FigureReads } from '../../history/kept-figures/figure-reads';
import type { BacklogChange } from '../../live/change';
import { milestoneCosts } from './milestone-cost';
import type { TaskFigures } from './task-figures';
import { summaryOf, type BacklogSummaries } from './summaries';
import { eventViewsOf, milestoneViewOf, requirementViewsOf, rowSources, taskViewOf } from './view-rows';

/**
 * The view of a decision that holds. The holding reads filter on a speaker, so a stored line here always has one, and
 * the page's read and a part's decisions both take their view from this one mapping.
 */
export function decisionViewOf(decision: DecisionRecord): BacklogDecisionView {
  return {
    id: decision.id as number,
    text: decision.text,
    who: decision.who,
    at: decision.createdAt,
    saidBy: decision.saidBy as BacklogDecisionView['saidBy'],
  };
}

/**
 * The merge requests a caller already holds by run key, which `itemsPart` fills from every row it builds, and the
 * tasks (by slug, or all) whose merge-request documents it must read again. It holds the task order last sent too,
 * handed in only when no write since can have moved it.
 */
export interface MergeRequestMemory {
  known: Map<string, string[]>;
  reread: ReadonlySet<string> | 'all';
  order?: readonly string[];
}

/** The status of every task the rows depend on, by slug: the rows' own and the known ones, and the rest read by slug. */
export async function statusesOf(
  backlogs: BacklogRepository,
  backlogId: number,
  rows: readonly BacklogTaskRecord[],
  known: readonly BacklogTaskRecord[] = [],
): Promise<Map<string, SubtaskStatus>> {
  const statuses = new Map([...known, ...rows].map((task) => [task.slug, task.status]));
  const missing = [...new Set(rows.flatMap((task) => task.depends))].filter((slug) => !statuses.has(slug));
  if (missing.length === 0) return statuses;
  for (const task of (await backlogs.taskRuns(backlogId, { taskId: In(missing) })).tasks) {
    statuses.set(task.slug, task.status);
  }
  return statuses;
}

/** What a batch's reads of one backlog gave: its items, its summary and the run rows it read, by run key. */
export interface LivePart {
  items: BacklogItemsPart;
  summaries: ListChanges<BacklogSummary>;
  runs: ReadonlyMap<string, RunEntity>;
}

/** The task rows, run rows and dependents that a change's reads gave, with the milestones whose tasks were read. */
class TaskPool {
  readonly tasks = new Map<string, BacklogTaskRecord>();
  readonly runs = new Map<string, RunEntity>();
  readonly dependents = new Map<number, number[]>();
  readonly milestones = new Set<number>();

  add(read: Awaited<ReturnType<BacklogRepository['taskRuns']>>): void {
    for (const task of read.tasks) this.tasks.set(task.slug, task);
    for (const [key, run] of read.runs) this.runs.set(key, run);
    for (const [id, waiting] of read.dependents) this.dependents.set(id, waiting);
  }

  /** The tasks of the pool in plan order that `keep` accepts. */
  inOrder(keep: (task: BacklogTaskRecord) => boolean): BacklogTaskRecord[] {
    return [...this.tasks.values()].filter(keep).sort((a, b) => a.position - b.position || (a.id ?? 0) - (b.id ?? 0));
  }
}

/** The parts of a backlog's page that a change touched, and the summary that goes with them. */
export class BacklogLiveParts {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly keptFigures: FigureReads,
    private readonly figures: TaskFigures,
    private readonly summaries: BacklogSummaries,
  ) {}

  /**
   * The change of the list that one backlog's summary is: that entry, and the names in the list's order; null when
   * there is none of this name. Given the backlogs and the backlog's milestones it holds, it reads nothing.
   */
  async summaryChange(
    name: string,
    held?: { backlogs: readonly BacklogRecord[]; milestones: readonly MilestoneRecord[] },
  ): Promise<ListChanges<BacklogSummary> | null> {
    const backlog = held?.backlogs.find((item) => item.name === name);
    if (held && backlog) {
      return {
        changed: [summaryOf(backlog, held.milestones)],
        removed: [],
        order: held.backlogs.map((item) => item.name),
      };
    }
    const [summary, backlogs] = await Promise.all([this.summaries.of(name), this.backlogs.listBacklogs()]);
    return summary === null ? null : { changed: [summary], removed: [], order: backlogs.map((item) => item.name) };
  }

  /**
   * The parts a batch's change to one backlog touched, from the backlogs the batch already read: the items, the
   * summary built from the same milestones, and the run rows read. Null when the backlog is not among them.
   */
  async part(
    change: BacklogChange,
    memory: MergeRequestMemory,
    touched: ReadonlyMap<string, ReadonlySet<string>> | undefined,
    backlogs: readonly BacklogRecord[],
  ): Promise<LivePart | null> {
    const backlog = backlogs.find((item) => item.name === change.backlog);
    if (backlog === undefined) return null;
    const milestones = await this.backlogs.milestones(backlog.id as number);
    const { items, runs } = await this.itemsOf(backlog, milestones, change, memory, touched);
    const summaries = await this.summaryChange(change.backlog, { backlogs, milestones });
    return { items, summaries: summaries as ListChanges<BacklogSummary>, runs };
  }

  /**
   * The items of a backlog's page that a change touched, and nothing else: each read names the items it takes, the
   * task rows by slug and the milestones by number, with the figures of only the runs they need. The milestones are the
   * ones the change names, which include those a task was moved from, and the ones of the task rows. A change of the
   * merge mode rebuilds every task row, since it decides which tasks wait for an OK. `touched` holds the run keys of the
   * subtasks a batch changed, by the slug of their epic task: the lines of those subtasks go with the part.
   */
  async itemsPart(
    change: BacklogChange,
    memory?: MergeRequestMemory,
    touched?: ReadonlyMap<string, ReadonlySet<string>>,
  ): Promise<BacklogItemsPart> {
    const backlog = await this.backlogs.findBacklog(change.backlog);
    if (backlog === null) throw new NotFoundException(`no backlog ${change.backlog}`);
    const milestones = await this.backlogs.milestones(backlog.id as number);
    return (await this.itemsOf(backlog, milestones, change, memory, touched)).items;
  }

  private async itemsOf(
    backlog: BacklogRecord,
    milestones: readonly MilestoneRecord[],
    change: BacklogChange,
    memory?: MergeRequestMemory,
    touched: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  ) {
    const id = backlog.id as number;
    const { rows, wanted, kept, runs } = await this.scopeOf(id, milestones, change);
    const figures = await this.figures.of(runs, memory && this.unchangedMergeRequests(memory, rows));
    if (memory) for (const [key, figure] of figures.byRun) memory.known.set(key, figure.mergeRequests);
    const statuses = await statusesOf(this.backlogs, id, rows, kept);
    const sources = rowSources(backlog, milestones, runs, figures, statuses);
    const costs = await milestoneCosts(
      this.keptFigures,
      wanted.map((item) => item.id as number),
    );
    const items: BacklogItemsPart = {
      ...(change.own
        ? {
            own: {
              repositories: backlog.repositories,
              readOnly: backlog.readOnly,
              mergeMode: backlog.mergeMode,
              paused: backlog.paused,
            },
          }
        : {}),
      tasks: {
        changed: rows.map((task) => taskViewOf(task, sources)),
        removed: change.removedTasks,
        order: memory?.order ? [...memory.order] : await this.backlogs.taskSlugs(id),
      },
      milestones: {
        changed: wanted.map((item) => milestoneViewOf(item, sources, { tasks: kept, figures, costs })),
        removed: [],
        order: milestones.map((item) => String(item.number)),
      },
      subtasks: await this.subtaskChanges(rows, runs, touched),
      ...(await this.addedOf(id, change, sources.numberOf)),
      descriptions: rows
        .filter((task) => change.descriptions.includes(task.slug))
        .map((task) => ({ slug: task.slug, revision: task.revision ?? 0, description: task.description })),
      briefs: {},
    };
    return { items, runs };
  }

  /** The lines of each epic task whose subtasks changed: the lines of the changed subtasks, and all the run keys in order. */
  private async subtaskChanges(
    rows: readonly { slug: string; runKey: string | null }[],
    runs: ReadonlyMap<string, RunEntity>,
    touched: ReadonlyMap<string, ReadonlySet<string>>,
  ): Promise<BacklogItemsPart['subtasks']> {
    const changes: BacklogItemsPart['subtasks'] = {};
    for (const row of rows) {
      const keys = touched.get(row.slug);
      const run = row.runKey === null ? undefined : runs.get(row.runKey);
      if (keys === undefined || run === undefined) continue;
      const lines = await this.figures.linesOf(run);
      changes[row.slug] = {
        changed: lines.filter((line) => keys.has(line.runKey)),
        removed: [],
        order: lines.map((line) => line.runKey),
      };
    }
    return changes;
  }

  /** The merge requests of the runs whose documents the change cannot have moved: all but the tasks to read again. */
  private unchangedMergeRequests(memory: MergeRequestMemory, rows: readonly { slug: string; runKey: string | null }[]) {
    const { reread } = memory;
    if (reread === 'all') return new Map<string, string[]>();
    const known = new Map(memory.known);
    for (const row of rows) if (row.runKey !== null && reread.has(row.slug)) known.delete(row.runKey);
    return known;
  }

  /** The decisions and events a change added, the newest decision's id, and the requirements when they changed. */
  private async addedOf(id: number, change: BacklogChange, numberOf: ReturnType<typeof rowSources>['numberOf']) {
    const [decided, events, requirements] = await Promise.all([
      change.firstDecisionId === null ? [] : this.backlogs.decisionTail(id, change.firstDecisionId),
      change.events > 0 ? this.backlogs.events(id, Math.min(change.events, BACKLOG_EVENTS_SHOWN)) : [],
      change.requirements ? this.requirementsOf(id, numberOf) : undefined,
    ]);
    return {
      ...(requirements ? { requirements } : {}),
      decisions: decided.map(decisionViewOf),
      lastDecisionId: decided.at(-1)?.id ?? null,
      endedDecisions: change.endedDecisionIds,
      events: eventViewsOf(events),
    };
  }

  /**
   * The task rows the change names, the rows of the tasks that depend on them (a settled task changes what they wait
   * for) and the tasks of the milestones whose figures it moves, each with its runs. The milestones the change names
   * are read first, each with its tasks' dependencies and dependents; a named task that none of them holds is read by
   * its slug, and then its milestone is read too.
   */
  private async scopeOf(id: number, milestones: readonly MilestoneRecord[], change: BacklogChange) {
    const numberOfId = new Map(milestones.map((item) => [item.id as number, item.number]));
    const slugs = new Set([...change.tasks, ...change.descriptions]);
    const numbers = new Set(change.milestones);
    const pool = new TaskPool();
    const readMilestones = async () => {
      const unread = milestones.filter((item) => numbers.has(item.number) && !pool.milestones.has(item.id as number));
      if (unread.length === 0) return;
      for (const item of unread) pool.milestones.add(item.id as number);
      pool.add(await this.backlogs.taskRuns(id, { milestoneId: In(unread.map((item) => item.id as number)) }, true));
    };
    if (change.mergeMode) pool.add(await this.backlogs.taskRuns(id, undefined, true));
    for (const task of pool.tasks.values()) numbers.add(numberOfId.get(task.milestoneId as number) as number);
    await readMilestones();
    const missing = [...slugs].filter((slug) => !pool.tasks.has(slug));
    if (missing.length > 0) {
      const extra = await this.backlogs.taskRuns(id, { taskId: In(missing) }, true);
      pool.add(extra);
      for (const task of extra.tasks) numbers.add(numberOfId.get(task.milestoneId as number) as number);
      await readMilestones();
    }
    const wanted = milestones.filter((item) => numbers.has(item.number));
    const wantedIds = new Set(wanted.map((item) => item.id as number));
    const read = pool.inOrder((task) => change.mergeMode || slugs.has(task.slug));
    const dependents = await this.dependentsOf(id, pool, read);
    return {
      rows: [...read, ...dependents.tasks],
      wanted,
      kept: pool.inOrder((task) => wantedIds.has(task.milestoneId as number)),
      runs: new Map([...pool.runs, ...dependents.runs]),
    };
  }

  /** The tasks that depend on any of the given tasks and are not among them, from the pool or read by id. */
  private async dependentsOf(backlogId: number, pool: TaskPool, tasks: readonly BacklogTaskRecord[]) {
    const held = new Set(tasks.flatMap((task) => (task.id === undefined ? [] : [task.id])));
    const ids = [...new Set(tasks.flatMap((task) => pool.dependents.get(task.id as number) ?? []))].filter(
      (runId) => !held.has(runId),
    );
    const known = pool.inOrder((task) => ids.includes(task.id as number));
    const unknown = ids.filter((runId) => !known.some((task) => task.id === runId));
    const read = unknown.length > 0 ? await this.backlogs.taskRuns(backlogId, { id: In(unknown) }) : null;
    return { tasks: [...known, ...(read?.tasks ?? [])], runs: read?.runs ?? new Map<string, RunEntity>() };
  }

  private async requirementsOf(backlogId: number, numberOf: ReturnType<typeof rowSources>['numberOf']) {
    const [requirements, tasks] = await Promise.all([
      this.backlogs.requirements(backlogId),
      this.backlogs.tasks(backlogId),
    ]);
    return requirementViewsOf(requirements, tasks, numberOf);
  }
}
