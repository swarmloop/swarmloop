import { Injectable, NotFoundException } from '@nestjs/common';
import { In, IsNull } from 'typeorm';
import {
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
import type { BacklogRecord } from '../../history/backlog/writers';
import type { RunEntity } from '../../history/entities';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import type { BacklogChange } from '../../live/change';
import { milestoneCosts, type MilestoneCost } from './milestone-cost';
import { TaskFigures } from './task-figures';
import { BacklogSummaries } from './summaries';
import { BacklogLiveParts, statusesOf, type LivePart, type MergeRequestMemory } from './live-parts';
import { milestoneNumbers, milestoneViewOf, requirementViewsOf, rowSources, taskNameOf, taskViewOf } from './view-rows';

type StoredBacklog = NonNullable<Awaited<ReturnType<BacklogRepository['findBacklog']>>>;

/** What one backlog's reads gave, for the view that is assembled from them. */
interface BacklogReads {
  milestones: Awaited<ReturnType<BacklogRepository['milestones']>>;
  requirements: BacklogView['requirements'];
  tasks: Awaited<ReturnType<BacklogRepository['taskRuns']>>['tasks'];
  shown: BacklogShown | null;
  taskCount: number;
  statuses: ReadonlyMap<string, SubtaskStatus>;
  lastDecisionId: number | null;
  costs: ReadonlyMap<number, MilestoneCost>;
  runs: ReadonlyMap<string, RunEntity>;
  figures: Awaited<ReturnType<TaskFigures['of']>>;
}

/** What the routes answer about backlogs. It only reads. */
@Injectable()
export class BacklogQueries {
  private readonly liveParts: BacklogLiveParts;

  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly keptFigures: FigureReads,
    private readonly figures: TaskFigures,
    private readonly summaries: BacklogSummaries,
  ) {
    this.liveParts = new BacklogLiveParts(backlogs, keptFigures, figures, summaries);
  }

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
  summaryChange(name: string): Promise<ListChanges<BacklogSummary> | null> {
    return this.liveParts.summaryChange(name);
  }

  /** What a batch's change to one backlog touched, from the backlogs the batch read: its items, its summary and the run rows read. */
  livePart(
    change: BacklogChange,
    memory: MergeRequestMemory,
    touched: ReadonlyMap<string, ReadonlySet<string>> | undefined,
    backlogs: readonly BacklogRecord[],
  ): Promise<LivePart | null> {
    return this.liveParts.part(change, memory, touched, backlogs);
  }

  /** The items of a backlog's page that a change touched, and nothing else. */
  itemsPart(
    change: BacklogChange,
    memory?: MergeRequestMemory,
    touched?: ReadonlyMap<string, ReadonlySet<string>>,
  ): Promise<BacklogItemsPart> {
    return this.liveParts.itemsPart(change, memory, touched);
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

  /** What an opened task adds to its row: its description, its files and the revision they were read at, with its row. */
  async taskDetail(name: string, slug: string): Promise<BacklogTaskDetail> {
    const { backlog, task, run } = await this.taskOf(name, slug);
    const id = backlog.id as number;
    const runs = new Map(task.runKey === null ? [] : [[task.runKey, run]]);
    const [milestones, figures, statuses] = await Promise.all([
      this.backlogs.milestones(id),
      this.figures.of(runs),
      statusesOf(this.backlogs, id, [task]),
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
    return decisions.map(({ id, text, who, createdAt }) => ({ id: id as number, text, who, at: createdAt }));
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
    const [{ tasks, runs }, stored, lastDecisionId, others] = await timed(phases, 'tasks', () =>
      Promise.all([
        this.shownReads(id, milestones, shown),
        this.backlogs.requirements(id),
        this.backlogs.lastDecisionId(id),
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
    const statuses = await statusesOf(this.backlogs, id, tasks);
    return this.assemble(backlog, {
      milestones,
      requirements,
      tasks,
      shown,
      taskCount: every.length,
      statuses,
      lastDecisionId,
      costs,
      runs,
      figures,
    });
  }

  private assemble(backlog: StoredBacklog, reads: BacklogReads): BacklogView {
    const { milestones, requirements, tasks, shown, taskCount, statuses, lastDecisionId, costs, runs, figures } = reads;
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
      lastDecisionId,
    };
  }
}
