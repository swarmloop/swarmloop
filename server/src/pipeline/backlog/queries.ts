import { Injectable, NotFoundException } from '@nestjs/common';
import { In } from 'typeorm';
import {
  BACKLOG_EVENTS_SHOWN,
  type BacklogDecisionView,
  type BacklogSubtaskView,
  type BacklogSummary,
  type BacklogTaskDetail,
  type BacklogView,
} from '../../contract/backlog/backlog';
import type { BacklogItemsPart } from '../../contract/backlog/chat';
import type { ListChanges } from '../../contract/views/list-changes';
import type { AcceptedMilestone } from '../../contract/views/overview/done';
import { timed, type PhaseTimes } from '../../core/output/phase-times';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { RunEntity } from '../../history/entities';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import type { BacklogChange } from '../../live/change';
import { milestoneCosts, type MilestoneCost } from './milestone-cost';
import { TaskFigures } from './task-figures';
import { BacklogSummaries } from './summaries';
import { eventViewsOf, milestoneViewOf, requirementViewsOf, rowSources, taskViewOf } from './view-rows';

type StoredBacklog = NonNullable<Awaited<ReturnType<BacklogRepository['findBacklog']>>>;

/**
 * The merge requests a caller already holds by run key, which `itemsPart` fills from every row it builds, and the
 * tasks (by slug, or all) whose merge-request documents it must read again.
 */
interface MergeRequestMemory {
  known: Map<string, string[]>;
  reread: ReadonlySet<string> | 'all';
}

/** What one backlog's reads gave, for the view that is assembled from them. */
interface BacklogReads {
  milestones: Awaited<ReturnType<BacklogRepository['milestones']>>;
  requirements: Awaited<ReturnType<BacklogRepository['requirements']>>;
  tasks: Awaited<ReturnType<BacklogRepository['taskRuns']>>['tasks'];
  decisions: Awaited<ReturnType<BacklogRepository['decisions']>>;
  events: Awaited<ReturnType<BacklogRepository['events']>>;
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
  ) {}

  /** A short summary of each backlog; `view` answers the whole of one. */
  list(phases?: PhaseTimes): Promise<BacklogSummary[]> {
    return this.summaries.list(phases);
  }

  async view(name: string, phases?: PhaseTimes): Promise<BacklogView> {
    const backlog = await this.backlogs.findBacklog(name);
    if (backlog === null) throw new NotFoundException(`no backlog ${name}`);
    return this.build(backlog, phases);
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
    const { read, kept, wanted } = await this.scopeOf(id, milestones, change);
    const rows = read?.tasks ?? [];
    const runs = new Map([...(read?.runs ?? []), ...(kept?.runs ?? [])]);
    const figures = await this.figures.of(runs, memory && this.unchangedMergeRequests(memory, read?.tasks ?? []));
    if (memory) for (const [key, figure] of figures.byRun) memory.known.set(key, figure.mergeRequests);
    const sources = rowSources(backlog, milestones, runs, figures);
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
        order: await this.backlogs.taskSlugs(id),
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

  /** The task rows the change names and the tasks of the milestones whose figures it moves, each with its runs. */
  private async scopeOf(
    id: number,
    milestones: Awaited<ReturnType<BacklogRepository['milestones']>>,
    change: BacklogChange,
  ) {
    const numberOfId = new Map(milestones.map((item) => [item.id as number, item.number]));
    const slugs = [...new Set([...change.tasks, ...change.descriptions])];
    const read =
      slugs.length > 0 || change.mergeMode ? await this.taskReads(id, change.mergeMode ? undefined : slugs) : null;
    const numbers = new Set(change.milestones);
    for (const task of read?.tasks ?? []) numbers.add(numberOfId.get(task.milestoneId as number) as number);
    const wanted = milestones.filter((item) => numbers.has(item.number));
    const ids = wanted.map((item) => item.id as number);
    return { read, wanted, kept: wanted.length > 0 ? await this.taskReads(id, undefined, ids) : null };
  }

  /** The tasks of some slugs or milestones, or all of the backlog's, with their runs. */
  private taskReads(backlogId: number, slugs?: string[], milestoneIds?: number[]) {
    return this.backlogs.taskRuns(backlogId, {
      ...(slugs ? { taskId: In(slugs) } : {}),
      ...(milestoneIds ? { milestoneId: In(milestoneIds) } : {}),
    });
  }

  private async requirementsOf(backlogId: number, numberOf: ReturnType<typeof rowSources>['numberOf']) {
    const [requirements, tasks] = await Promise.all([
      this.backlogs.requirements(backlogId),
      this.backlogs.tasks(backlogId),
    ]);
    return requirementViewsOf(requirements, tasks, numberOf);
  }

  /** What an opened task adds to its row: its description and the revision it was read at. */
  async taskDetail(name: string, slug: string): Promise<BacklogTaskDetail> {
    const { task } = await this.taskOf(name, slug);
    return { slug: task.slug, revision: task.revision ?? 0, description: task.description };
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
    return found;
  }

  private async build(backlog: StoredBacklog, phases?: PhaseTimes): Promise<BacklogView> {
    const id = backlog.id as number;
    const [milestones, requirements, { tasks, runs }, decisions, events] = await timed(phases, 'tasks', () =>
      Promise.all([
        this.backlogs.milestones(id),
        this.backlogs.requirements(id),
        this.backlogs.taskRuns(id),
        this.backlogs.decisions(id),
        this.backlogs.events(id, BACKLOG_EVENTS_SHOWN),
      ]),
    );
    const costs = await milestoneCosts(
      this.keptFigures,
      milestones.map((milestone) => milestone.id as number),
    );
    const figures = await timed(phases, 'figures', () => this.figures.of(runs));
    return this.assemble(backlog, { milestones, requirements, tasks, decisions, events, costs, runs, figures });
  }

  private assemble(backlog: StoredBacklog, reads: BacklogReads): BacklogView {
    const { milestones, requirements, tasks, decisions, events, costs, runs, figures } = reads;
    const sources = rowSources(backlog, milestones, runs, figures);
    return {
      name: backlog.name,
      owner: backlog.owner,
      repositories: backlog.repositories,
      mergeMode: backlog.mergeMode,
      paused: backlog.paused,
      milestones: milestones.map((milestone) => milestoneViewOf(milestone, sources, { tasks, figures, costs })),
      requirements: requirementViewsOf(requirements, tasks, sources.numberOf),
      tasks: tasks.map((task) => taskViewOf(task, sources)),
      decisionCount: decisions.length,
      events: eventViewsOf(events),
    };
  }
}
