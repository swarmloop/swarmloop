import { Injectable, NotFoundException } from '@nestjs/common';
import type { BacklogTaskView, BacklogView } from '../../contract/backlog/backlog';
import type { AcceptedMilestone } from '../../contract/views/overview/done';
import { fileRoute } from '../../contract/documents/run-files';
import type { PhaseTimes } from '../../core/output/phase-times';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { RunEntity } from '../../history/entities';
import { BacklogChatRepository } from '../../history/backlog/chat.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState } from '../../history/run-state';
import { milestoneCost } from './milestone-cost';
import { noFigures, TaskFigures } from './task-figures';
import { shownFacts } from './planner/facts/record-facts';

const EVENT_LIMIT = 50;

type StoredBacklog = NonNullable<Awaited<ReturnType<BacklogRepository['findBacklog']>>>;

/** What one backlog's reads gave, for the view that is assembled from them. */
interface BacklogReads {
  milestones: Awaited<ReturnType<BacklogRepository['milestones']>>;
  requirements: Awaited<ReturnType<BacklogRepository['requirements']>>;
  tasks: Awaited<ReturnType<BacklogRepository['tasks']>>;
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
    private readonly runs: RunRepository,
    private readonly chat: BacklogChatRepository,
    private readonly figures: TaskFigures,
  ) {}

  async list(phases?: PhaseTimes): Promise<BacklogView[]> {
    return Promise.all((await this.backlogs.listBacklogs()).map((backlog) => this.build(backlog, phases)));
  }

  async view(name: string): Promise<BacklogView> {
    const backlog = await this.backlogs.findBacklog(name);
    if (backlog === null) throw new NotFoundException(`no backlog ${name}`);
    return this.build(backlog);
  }

  /**
   * The accepted milestones of every backlog and the run keys of their tasks. It reads the backlogs, milestones
   * and tasks only, never a run, so its statements grow with the backlogs and not with the runs.
   */
  async acceptedMilestones(): Promise<AcceptedMilestone[]> {
    const found = await Promise.all(
      (await this.backlogs.listBacklogs()).map(async (backlog) => {
        const id = backlog.id as number;
        const [milestones, tasks] = await Promise.all([this.backlogs.milestones(id), this.backlogs.tasks(id)]);
        return milestones
          .filter((milestone) => milestone.status === 'accepted')
          .map((milestone) => ({
            backlog: backlog.name,
            number: milestone.number,
            title: milestone.title,
            runKeys: tasks.filter((task) => task.milestoneId === milestone.id).flatMap((task) => task.runKey ?? []),
          }));
      }),
    );
    return found.flat();
  }

  private async build(backlog: StoredBacklog, phases?: PhaseTimes): Promise<BacklogView> {
    const id = backlog.id as number;
    const [milestones, requirements, tasks, decisions, events, turnUsd] = await this.timed(
      phases,
      'backlog reads',
      () =>
        Promise.all([
          this.backlogs.milestones(id),
          this.backlogs.requirements(id),
          this.backlogs.tasks(id),
          this.backlogs.decisions(id),
          this.backlogs.events(id, EVENT_LIMIT),
          this.chat.usdByMilestone(id),
        ]),
    );
    const runs = await this.timed(phases, 'started runs', () => this.startedRuns(tasks));
    const figures = await this.timed(phases, 'task figures', () => this.figures.of(runs));
    return this.timed(phases, 'assemble', () =>
      Promise.resolve(
        this.assemble(backlog, { milestones, requirements, tasks, decisions, events, turnUsd, runs, figures }),
      ),
    );
  }

  /** Runs the read, and adds its time to the phase when the caller keeps phase times. */
  private timed<T>(phases: PhaseTimes | undefined, name: string, work: () => Promise<T>): Promise<T> {
    return phases === undefined ? work() : phases.time(name, work);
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
        description: task.description,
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
      decisions: decisions.map(({ text, who, createdAt }) => ({ text, who, at: createdAt })),
      events: events.map(({ kind, facts, createdAt }) => ({ kind, facts: shownFacts(facts), at: createdAt })),
    };
  }

  /** The run of each started task, read from its own row by key; a key the server does not know has none. */
  private async startedRuns(tasks: { runKey: string | null }[]): Promise<Map<string, RunEntity>> {
    const keys = [...new Set(tasks.flatMap((task) => (task.runKey === null ? [] : [task.runKey])))];
    const rows = await Promise.all(keys.map((key) => this.runs.findRun(key)));
    return new Map(keys.flatMap((key, index) => (rows[index] === null ? [] : [[key, rows[index]] as const])));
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
