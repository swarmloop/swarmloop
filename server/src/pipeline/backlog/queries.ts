import { Injectable, NotFoundException } from '@nestjs/common';
import { In, IsNull } from 'typeorm';
import {
  BACKLOG_EVENTS_SHOWN,
  type BacklogDecisionView,
  type BacklogShown,
  type BacklogSubtaskView,
  type BacklogSummary,
  type BacklogTaskDetail,
  type BacklogTaskName,
  type BacklogView,
} from '../../contract/backlog/backlog';
import type { ChatNamed } from '../../contract/backlog/chat-names';
import type { BacklogItemsPart } from '../../contract/backlog/chat';
import type { ListChanges } from '../../contract/views/list-changes';
import type { SubtaskStatus } from '../../contract/steps/subtask';
import type { AcceptedMilestone } from '../../contract/views/overview/done';
import { timed, type PhaseTimes } from '../../core/output/phase-times';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { BacklogTaskRecord } from '../../history/backlog/writers';
import type { RunEntity } from '../../history/entities';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { RunDependencyRepository } from '../../history/runs/dependencies/run-dependency.repository';
import type { BacklogChange } from '../../live/change';
import { milestoneCosts, type MilestoneCost } from './milestone-cost';
import { TaskFigures } from './task-figures';
import { BacklogSummaries } from './summaries';
import {
  eventViewsOf,
  milestoneNumbers,
  milestoneViewOf,
  requirementViewsOf,
  rowSources,
  taskNameOf,
  taskViewOf,
} from './view-rows';

type StoredBacklog = NonNullable<Awaited<ReturnType<BacklogRepository['findBacklog']>>>;

/**
 * The merge requests a caller already holds by run key, which `itemsPart` fills from every row it builds, and the
 * tasks (by slug, or all) whose merge-request documents it must read again. It holds the task order last sent too,
 * handed in only when no write since can have moved it.
 */
interface MergeRequestMemory {
  known: Map<string, string[]>;
  reread: ReadonlySet<string> | 'all';
  order?: readonly string[];
}

/** What one backlog's reads gave, for the view that is assembled from them. */
interface BacklogReads {
  milestones: Awaited<ReturnType<BacklogRepository['milestones']>>;
  requirements: BacklogView['requirements'];
  tasks: Awaited<ReturnType<BacklogRepository['taskRuns']>>['tasks'];
  shown: BacklogShown | null;
  taskCount: number;
  statuses: ReadonlyMap<string, SubtaskStatus>;
  decisions: Awaited<ReturnType<BacklogRepository['decisions']>>;
  costs: ReadonlyMap<number, MilestoneCost>;
  runs: ReadonlyMap<string, RunEntity>;
  figures: Awaited<ReturnType<TaskFigures['of']>>;
}

/** What the routes answer about backlogs. It only reads. */
@Injectable()
export class BacklogQueries {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly keptFigures: FigureReads,
    private readonly figures: TaskFigures,
    private readonly summaries: BacklogSummaries,
    private readonly dependencies: RunDependencyRepository,
  ) {}

  /** A short summary of each backlog; `view` answers the whole of one. */
  list(phases?: PhaseTimes): Promise<BacklogSummary[]> {
    return this.summaries.list(phases);
  }

  /** The page of a backlog with the tasks of the milestone word it takes (a number, `items` or `all`); with none, no task rows. */
  async view(name: string, shown?: BacklogShown, phases?: PhaseTimes): Promise<BacklogView> {
    const backlog = await this.backlogs.findBacklog(name);
    if (backlog === null) throw new NotFoundException(`no backlog ${name}`);
    return this.build(backlog, shown ?? null, phases);
  }

  /** The summary of one backlog, as its entry of `list` has it; null when there is none of this name. */
  summary(name: string): Promise<BacklogSummary | null> {
    return this.summaries.of(name);
  }

  /** The change of the list that one backlog's summary is: that entry, and the names in the list's order; null when there is none of this name. */
  async summaryChange(name: string): Promise<ListChanges<BacklogSummary> | null> {
    const [summary, backlogs] = await Promise.all([this.summaries.of(name), this.backlogs.listBacklogs()]);
    return summary === null
      ? null
      : { changed: [summary], removed: [], order: backlogs.map((backlog) => backlog.name) };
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
    touched: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  ): Promise<BacklogItemsPart> {
    const backlog = await this.backlogs.findBacklog(change.backlog);
    if (backlog === null) throw new NotFoundException(`no backlog ${change.backlog}`);
    const id = backlog.id as number;
    const milestones = await this.backlogs.milestones(id);
    const { read, dependents, kept, wanted } = await this.scopeOf(id, milestones, change);
    const rows = [...(read?.tasks ?? []), ...dependents.tasks];
    const runs = new Map([...(read?.runs ?? []), ...dependents.runs, ...(kept?.runs ?? [])]);
    const figures = await this.figures.of(runs, memory && this.unchangedMergeRequests(memory, rows));
    if (memory) for (const [key, figure] of figures.byRun) memory.known.set(key, figure.mergeRequests);
    const statuses = await this.statusesOf(id, rows, kept?.tasks);
    const sources = rowSources(backlog, milestones, runs, figures, statuses);
    const costs = await milestoneCosts(
      this.keptFigures,
      wanted.map((item) => item.id as number),
    );
    return {
      ...(change.own
        ? { own: { repositories: backlog.repositories, mergeMode: backlog.mergeMode, paused: backlog.paused } }
        : {}),
      tasks: {
        changed: rows.map((task) => taskViewOf(task, sources)),
        removed: change.removedTasks,
        order: memory?.order ? [...memory.order] : await this.backlogs.taskSlugs(id),
      },
      milestones: {
        changed: wanted.map((item) => milestoneViewOf(item, sources, { tasks: kept?.tasks ?? [], figures, costs })),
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

  /** The decisions and events a change added, how many decisions there are, and the requirements when they changed. */
  private async addedOf(id: number, change: BacklogChange, numberOf: ReturnType<typeof rowSources>['numberOf']) {
    const [decided, events, requirements] = await Promise.all([
      this.backlogs.decisionTail(id, change.decisions),
      change.events > 0 ? this.backlogs.events(id, Math.min(change.events, BACKLOG_EVENTS_SHOWN)) : [],
      change.requirements ? this.requirementsOf(id, numberOf) : undefined,
    ]);
    return {
      ...(requirements ? { requirements } : {}),
      decisions: decided.added.map(({ text, who, createdAt }) => ({ text, who, at: createdAt })),
      decisionCount: decided.total,
      events: eventViewsOf(events),
    };
  }

  /**
   * The task rows the change names, the rows of the tasks that depend on them (a settled task changes what they wait
   * for) and the tasks of the milestones whose figures it moves, each with its runs.
   */
  private async scopeOf(
    id: number,
    milestones: Awaited<ReturnType<BacklogRepository['milestones']>>,
    change: BacklogChange,
  ) {
    const numberOfId = new Map(milestones.map((item) => [item.id as number, item.number]));
    const slugs = [...new Set([...change.tasks, ...change.descriptions])];
    const read =
      slugs.length > 0 || change.mergeMode
        ? await this.taskReads(id, change.mergeMode ? undefined : { taskId: In(slugs) })
        : null;
    const numbers = new Set(change.milestones);
    for (const task of read?.tasks ?? []) numbers.add(numberOfId.get(task.milestoneId as number) as number);
    const wanted = milestones.filter((item) => numbers.has(item.number));
    const ids = wanted.map((item) => item.id as number);
    const kept = wanted.length > 0 ? await this.taskReads(id, { milestoneId: In(ids) }) : null;
    return { read, dependents: await this.dependentsOf(id, read?.tasks ?? []), wanted, kept };
  }

  /** The tasks that depend on any of the given tasks and are not among them, with their runs. */
  private async dependentsOf(backlogId: number, tasks: readonly BacklogTaskRecord[]) {
    const held = new Set(tasks.flatMap((task) => (task.id === undefined ? [] : [task.id])));
    const links = await this.dependencies.dependentsOf([...held]);
    const ids = [...new Set([...links.values()].flat())].filter((runId) => !held.has(runId));
    return ids.length > 0
      ? this.taskReads(backlogId, { id: In(ids) })
      : { tasks: [], runs: new Map<string, RunEntity>() };
  }

  /** The tasks that match the narrowing, or all of the backlog's, with their runs. */
  private taskReads(backlogId: number, only?: Parameters<BacklogRepository['taskRuns']>[1]) {
    return this.backlogs.taskRuns(backlogId, only);
  }

  /** The tasks the milestone word names, with their runs. */
  private async shownReads(
    backlogId: number,
    milestones: readonly { id?: number; number: number }[],
    shown: BacklogShown | null,
  ) {
    if (shown === 'all') return this.taskReads(backlogId);
    if (shown === 'items') return this.taskReads(backlogId, { milestoneId: IsNull() });
    const milestone = milestones.find((item) => item.number === shown);
    return shown === null || milestone === undefined
      ? { tasks: [], runs: new Map<string, RunEntity>() }
      : this.taskReads(backlogId, { milestoneId: In([milestone.id as number]) });
  }

  /** The status of every task the rows depend on, by slug: the rows' own and the known ones, and the rest read by slug. */
  private async statusesOf(
    backlogId: number,
    rows: readonly BacklogTaskRecord[],
    known: readonly BacklogTaskRecord[] = [],
  ): Promise<Map<string, SubtaskStatus>> {
    const statuses = new Map([...known, ...rows].map((task) => [task.slug, task.status]));
    const missing = [...new Set(rows.flatMap((task) => task.depends))].filter((slug) => !statuses.has(slug));
    if (missing.length === 0) return statuses;
    for (const task of (await this.taskReads(backlogId, { taskId: In(missing) })).tasks) {
      statuses.set(task.slug, task.status);
    }
    return statuses;
  }

  private async requirementsOf(backlogId: number, numberOf: ReturnType<typeof rowSources>['numberOf']) {
    const [requirements, tasks] = await Promise.all([
      this.backlogs.requirements(backlogId),
      this.backlogs.tasks(backlogId),
    ]);
    return requirementViewsOf(requirements, tasks, numberOf);
  }

  /** What an opened task adds to its row: its description, its files and the revision they were read at, with its row. */
  async taskDetail(name: string, slug: string): Promise<BacklogTaskDetail> {
    const { backlog, task, run } = await this.taskOf(name, slug);
    const id = backlog.id as number;
    const runs = new Map(task.runKey === null ? [] : [[task.runKey, run]]);
    const [milestones, figures, statuses] = await Promise.all([
      this.backlogs.milestones(id),
      this.figures.of(runs),
      this.statusesOf(id, [task]),
    ]);
    const sources = rowSources(backlog, milestones, runs, figures, statuses);
    return {
      slug: task.slug,
      revision: task.revision ?? 0,
      description: task.description,
      files: task.files,
      task: taskViewOf(task, sources),
    };
  }

  /** Every task of a backlog in plan order by name, status and milestone: what the task editor reads when it opens. */
  async taskNames(name: string): Promise<BacklogTaskName[]> {
    const backlog = await this.backlogs.findBacklog(name);
    if (backlog === null) throw new NotFoundException(`no backlog ${name}`);
    const id = backlog.id as number;
    const [milestones, tasks] = await Promise.all([this.backlogs.milestones(id), this.backlogs.tasks(id)]);
    const numberOf = milestoneNumbers(milestones);
    return tasks.map((task) => taskNameOf(task, numberOf));
  }

  /** The names of the tasks the chat names, by slug and by milestone, in plan order: it reads only those tasks. */
  async chatNames(backlogId: number, named: ChatNamed): Promise<BacklogTaskName[]> {
    const milestones = await this.backlogs.milestones(backlogId);
    const ids = milestones.filter((item) => named.milestones.includes(item.number)).map((item) => item.id as number);
    if (named.slugs.length === 0 && ids.length === 0) return [];
    const [bySlug, byMilestone, order] = await Promise.all([
      named.slugs.length > 0 ? this.taskReads(backlogId, { taskId: In(named.slugs) }) : { tasks: [] },
      ids.length > 0 ? this.taskReads(backlogId, { milestoneId: In(ids) }) : { tasks: [] },
      this.backlogs.taskSlugs(backlogId),
    ]);
    const numberOf = milestoneNumbers(milestones);
    const found = new Map(
      [...bySlug.tasks, ...byMilestone.tasks].map((task) => [task.slug, taskNameOf(task, numberOf)]),
    );
    return order.flatMap((slug) => found.get(slug) ?? []);
  }

  /** The decisions of a backlog, oldest first: the list its folded section reads when it opens. */
  async decisions(name: string): Promise<BacklogDecisionView[]> {
    const backlog = await this.backlogs.findBacklog(name);
    if (backlog === null) throw new NotFoundException(`no backlog ${name}`);
    const decisions = await this.backlogs.decisions(backlog.id as number);
    return decisions.map(({ text, who, createdAt }) => ({ text, who, at: createdAt }));
  }

  /** The subtask lines of a task's run; none for a task without a run. */
  async subtaskLines(name: string, slug: string): Promise<BacklogSubtaskView[]> {
    const { task, run } = await this.taskOf(name, slug);
    return task.runKey === null ? [] : this.figures.linesOf(run);
  }

  /**
   * The accepted milestones of every backlog and the run keys of their tasks. It reads the milestones and the task
   * runs' state columns only, never a run's flow, so its statements do not grow with the runs.
   */
  acceptedMilestones(): Promise<AcceptedMilestone[]> {
    return this.backlogs.acceptedMilestoneRuns();
  }

  /** Which of the given milestones of a backlog are accepted now: a narrow read of their status, no runs. */
  acceptedAmong(backlog: string, numbers: number[]): Promise<number[]> {
    return this.backlogs.acceptedAmong(backlog, numbers);
  }

  private async taskOf(name: string, slug: string) {
    const backlog = await this.backlogs.findBacklog(name);
    if (backlog === null) throw new NotFoundException(`no backlog ${name}`);
    const found = await this.backlogs.taskRun(backlog.id as number, slug);
    if (found === null) throw new NotFoundException(`no task ${slug} in backlog ${name}`);
    return { backlog, ...found };
  }

  private async build(backlog: StoredBacklog, shown: BacklogShown | null, phases?: PhaseTimes): Promise<BacklogView> {
    const id = backlog.id as number;
    const milestones = await this.backlogs.milestones(id);
    // Every task record is read once: the read of all milestones already holds them, else a read of its own gives the requirements' tasks and the count.
    const [{ tasks, runs }, stored, decisions, others] = await timed(phases, 'tasks', () =>
      Promise.all([
        this.shownReads(id, milestones, shown),
        this.backlogs.requirements(id),
        this.backlogs.decisions(id),
        shown === 'all' ? null : this.backlogs.tasks(id),
      ]),
    );
    const every = others ?? tasks;
    const requirements = requirementViewsOf(stored, every, milestoneNumbers(milestones));
    const costs = await milestoneCosts(
      this.keptFigures,
      milestones.map((milestone) => milestone.id as number),
    );
    const figures = await timed(phases, 'figures', () => this.figures.of(runs));
    const statuses = await this.statusesOf(id, tasks);
    return this.assemble(backlog, {
      milestones,
      requirements,
      tasks,
      shown,
      taskCount: every.length,
      statuses,
      decisions,
      costs,
      runs,
      figures,
    });
  }

  private assemble(backlog: StoredBacklog, reads: BacklogReads): BacklogView {
    const { milestones, requirements, tasks, shown, taskCount, statuses, decisions, costs, runs, figures } = reads;
    const sources = rowSources(backlog, milestones, runs, figures, statuses);
    return {
      name: backlog.name,
      owner: backlog.owner,
      repositories: backlog.repositories,
      mergeMode: backlog.mergeMode,
      paused: backlog.paused,
      milestones: milestones.map((milestone) => milestoneViewOf(milestone, sources, { tasks, figures, costs })),
      requirements,
      tasks: tasks.map((task) => taskViewOf(task, sources)),
      shown,
      taskCount,
      decisionCount: decisions.length,
    };
  }
}
