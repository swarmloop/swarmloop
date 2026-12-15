import { Injectable, NotFoundException } from '@nestjs/common';
import type {
  BacklogDecisionView,
  BacklogSubtaskView,
  BacklogSummary,
  BacklogTaskDetail,
  BacklogTaskView,
  BacklogView,
} from '../../contract/backlog/backlog';
import type { AcceptedMilestone } from '../../contract/views/overview/done';
import { fileRoute } from '../../contract/documents/run-files';
import { timed, type PhaseTimes } from '../../core/output/phase-times';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { RunEntity } from '../../history/entities';
import { BacklogChatRepository } from '../../history/backlog/chat.repository';
import { storedState } from '../../history/run-state';
import { milestoneCost } from './milestone-cost';
import { noFigures, TaskFigures } from './task-figures';
import { BacklogSummaries } from './summaries';
import { shownFacts } from './planner/facts/record-facts';

const EVENT_LIMIT = 50;

type StoredBacklog = NonNullable<Awaited<ReturnType<BacklogRepository['findBacklog']>>>;

/** What one backlog's reads gave, for the view that is assembled from them. */
interface BacklogReads {
  milestones: Awaited<ReturnType<BacklogRepository['milestones']>>;
  requirements: Awaited<ReturnType<BacklogRepository['requirements']>>;
  tasks: Awaited<ReturnType<BacklogRepository['taskRuns']>>['tasks'];
  decisions: Awaited<ReturnType<BacklogRepository['decisions']>>;
  events: Awaited<ReturnType<BacklogRepository['events']>>;
  turnUsd: Awaited<ReturnType<BacklogChatRepository['usdByMilestone']>>;
  runs: ReadonlyMap<string, RunEntity>;
  figures: Awaited<ReturnType<TaskFigures['of']>>;
}

/** What the routes answer about backlogs. It only reads. */
@Injectable()
export class BacklogQueries {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly chat: BacklogChatRepository,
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

  private async taskOf(name: string, slug: string) {
    const backlog = await this.backlogs.findBacklog(name);
    if (backlog === null) throw new NotFoundException(`no backlog ${name}`);
    const found = await this.backlogs.taskRun(backlog.id as number, slug);
    if (found === null) throw new NotFoundException(`no task ${slug} in backlog ${name}`);
    return found;
  }

  private async build(backlog: StoredBacklog, phases?: PhaseTimes): Promise<BacklogView> {
    const id = backlog.id as number;
    const [milestones, requirements, { tasks, runs }, decisions, events, turnUsd] = await timed(phases, 'tasks', () =>
      Promise.all([
        this.backlogs.milestones(id),
        this.backlogs.requirements(id),
        this.backlogs.taskRuns(id),
        this.backlogs.decisions(id),
        this.backlogs.events(id, EVENT_LIMIT),
        this.chat.usdByMilestone(id),
      ]),
    );
    const figures = await timed(phases, 'figures', () => this.figures.of(runs));
    return this.assemble(backlog, { milestones, requirements, tasks, decisions, events, turnUsd, runs, figures });
  }

  private assemble(backlog: StoredBacklog, reads: BacklogReads): BacklogView {
    const { milestones, requirements, tasks, decisions, events, turnUsd, runs, figures } = reads;
    const figureOf = (runKey: string | null) =>
      (runKey === null ? undefined : figures.byRun.get(runKey)) ?? noFigures();
    const costed = tasks.map((task) => ({ milestoneId: task.milestoneId, usd: figureOf(task.runKey).usd }));
    const numbers = new Map(milestones.map((milestone) => [milestone.id as number, milestone.number]));
    const numberOf = (milestoneId: number | null) => (milestoneId === null ? null : (numbers.get(milestoneId) ?? null));
    return {
      name: backlog.name,
      owner: backlog.owner,
      repositories: backlog.repositories,
      mergeMode: backlog.mergeMode,
      paused: backlog.paused,
      milestones: milestones.map(({ id: milestoneId, number, title, goal, status, queuedAfterId }) => ({
        number,
        title,
        goal,
        status,
        queuedAfter: numberOf(queuedAfterId ?? null),
        etaMs: figures.milestoneEta(tasks.filter((task) => task.milestoneId === milestoneId)),
        cost: milestoneCost(milestoneId as number, costed, turnUsd),
      })),
      requirements: requirements.map((requirement) => ({
        ref: requirement.ref,
        milestone: numberOf(requirement.milestoneId) as number,
        text: requirement.text,
        status: requirement.status,
        closedBy: this.closedBy(requirement, tasks),
      })),
      tasks: tasks.map((task) => ({
        key: task.key,
        slug: task.slug,
        title: task.title,
        covers: task.covers,
        depends: task.depends,
        files: task.files,
        milestone: numberOf(task.milestoneId),
        status: task.status,
        note: task.note,
        runKey: task.runKey,
        run: this.runStateOf(task.runKey, runs),
        waitsForOk:
          task.runKey !== null &&
          task.status === 'green' &&
          !task.mergeOk &&
          (backlog.mergeMode === 'ok' || task.manual),
        repositories: task.repositories,
        merged: task.merged,
        revision: task.revision ?? 0,
        attachments: task.attachments.map((ref) => ({
          ...ref,
          path: fileRoute(task.runKey ?? task.attachmentsOwner ?? task.key, 'attachments', ref.name),
        })),
        position: task.position,
        ...figureOf(task.runKey),
      })),
      decisionCount: decisions.length,
      events: events.map(({ kind, facts, createdAt }) => ({ kind, facts: shownFacts(facts), at: createdAt })),
    };
  }

  /** The state of a task's run from the run's row; null when the task has no run or the server does not know its key. */
  private runStateOf(runKey: string | null, runs: ReadonlyMap<string, RunEntity>): BacklogTaskView['run'] {
    const row = runKey === null ? undefined : runs.get(runKey);
    if (row === undefined) return null;
    const { state, reason, outcome } = storedState(row);
    return { state, stateReason: reason, outcome };
  }

  /** The merged tasks that cover a closed requirement, in task order; a hand close has none. */
  private closedBy(
    requirement: { ref: string; status: string },
    tasks: { slug: string; status: string; covers: string[] }[],
  ): string[] {
    if (requirement.status !== 'closed') return [];
    return tasks
      .filter((task) => task.status === 'merged' && task.covers.includes(requirement.ref))
      .map((task) => task.slug);
  }
}
