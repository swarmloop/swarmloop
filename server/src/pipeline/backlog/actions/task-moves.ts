import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { MoveItemBody } from '../../../contract/commands/backlog-actions';
import type { BacklogWriters } from '../../../history/backlog/writers';
import { BacklogRepository, type BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import {
  BacklogActionSupport,
  outcome,
  type Backlog,
  type Milestone,
  type Outcome,
  type PlannerContext,
} from './action-support';
import { BacklogQueries } from '../queries';
import { checkMilestoneOrder } from '../scheduling/rules';
import { saveEdges, chainBacklog, type ChainedBacklog } from '../scheduling/file-chain';
import { RepositoryDocs } from '../../../steps/shared/subtasks/repository-docs';
import { claimOrRefuse, holdOrRefuse } from './task-claim';
import {
  checkNotSettled,
  checkNotStartedForChange,
  checkRunnable,
  checkTasks,
  isStarted,
  type TaskScope,
} from '../scheduling/task-rules';

/** Whether the dependency of `waiting` on `on` holds a move: a person or a planner wrote it and neither task has started. */
function holds(waiting: BacklogTaskRecord, on: BacklogTaskRecord | undefined): boolean {
  return on !== undefined && !isStarted(waiting) && !isStarted(on) && !(waiting.chained ?? []).includes(on.slug);
}

/** Where a task goes: its milestone and its place in the plan order, and the lookups the actions on tasks share. */
@Injectable()
export class TaskMoves implements OnApplicationBootstrap {
  private readonly logger = new Logger(TaskMoves.name);

  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly queries: BacklogQueries,
    private readonly support: BacklogActionSupport,
    private readonly docs: RepositoryDocs,
  ) {}

  /**
   * At server start every backlog that is not being deleted, paused ones included, is chained once: the edges an older
   * rule made go, so a task that waited only for one starts on the first pass. A backlog that fails is logged with its
   * name and the reason; the others go on, and its next change or the next start chains it.
   */
  async onApplicationBootstrap(): Promise<void> {
    const live = (await this.backlogs.storedBacklogs()).filter(({ deleting }) => !deleting);
    for (const { record } of live) {
      try {
        await this.backlogs.transaction((writers) => this.rechain(writers, record));
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.error(`backlog ${record.name} not chained at start: ${reason}`);
      }
    }
  }

  async moveItem<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    slug: string,
    body: MoveItemBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    const who = this.support.person(actor);
    const backlog = await this.support.load(name, context);
    const reads = this.support.reads(context);
    const existing = await reads.tasks(backlog.id as number);
    const task = this.find(existing, slug);
    checkNotStartedForChange(task);
    checkNotSettled(task);
    const milestones = await reads.milestones(backlog.id as number);
    const milestoneId = this.milestoneId(milestones, body.milestone);
    checkRunnable({ ...task, milestoneId }, backlog.readOnly);
    const others = existing.filter((other) => other.slug !== slug);
    const { chained, mine } = await this.chainChecked(backlog, others, [{ ...task, milestoneId }], reads);
    this.checkQueueOrder(milestones, existing, chained);
    const change = await this.support.change(context, name, async (writers) => {
      await claimOrRefuse(writers, task, task.revision ?? 0);
      await writers.saveTask(mine[0]);
      await this.writeEdges(writers, chained, mine);
      await this.support.record(
        writers,
        backlog.id as number,
        who,
        'move item',
        { task: slug, milestone: `M${body.milestone}` },
        context,
      );
    });
    return outcome(this.queries, change, context);
  }

  /**
   * The tasks of a group with `task` put at the 0-based `position` (past the end goes to the end), renumbered from 0
   * in one run, and the others whose position changed. A task never goes above a task it waits for through a
   * dependency a person or a planner wrote, nor below a task that waits for it so: the refusal says which stays below
   * which. A chain edge holds no move, the chain is made again from the new order; nor does a task that has started.
   */
  place(
    group: BacklogTaskRecord[],
    task: BacklogTaskRecord,
    position: number,
  ): { placed: BacklogTaskRecord; moved: BacklogTaskRecord[] } {
    if (!Number.isInteger(position) || position < 0) {
      throw new BadRequestException('the position of a task is a whole number, 0 or more');
    }
    const others = group
      .filter((other) => other.slug !== task.slug)
      .sort((left, right) => left.position - right.position || (left.id ?? 0) - (right.id ?? 0));
    const at = Math.min(position, others.length);
    const order = [...others.slice(0, at), task, ...others.slice(at)];
    const index = (slug: string) => order.findIndex((other) => other.slug === slug);
    for (const [place, other] of order.entries()) {
      if (other.slug === task.slug) {
        const below = other.depends.find((slug) => index(slug) > place && holds(other, order[index(slug)]));
        if (below !== undefined) throw new ConflictException(`${other.slug} waits for ${below}: it stays below it`);
      } else if (other.depends.includes(task.slug) && place < at && holds(other, task)) {
        throw new ConflictException(`${other.slug} waits for ${task.slug}: it stays below it`);
      }
    }
    const numbered = order.map((other, place) => ({ ...other, position: place }));
    const moved = numbered.filter(
      (other, place) => other.slug !== task.slug && other.position !== order[place].position,
    );
    return { placed: numbered[at], moved };
  }

  /**
   * Saves the tasks a placement renumbered, each held as `read` it, at its revision, which it keeps, with the edges the
   * chain gave it.
   */
  async saveMoved(
    writers: BacklogWriters,
    chained: ChainedBacklog,
    moved: BacklogTaskRecord[],
    read: BacklogTaskRecord[],
  ): Promise<void> {
    await holdOrRefuse(
      writers,
      read.filter(({ slug }) => moved.some((record) => record.slug === slug)),
    );
    for (const record of moved) {
      await writers.saveTask(chained.tasks.find(({ slug }) => slug === record.slug) as BacklogTaskRecord);
    }
  }

  /**
   * In the planner's hands, a task that fixes a red main or tunes a repository's checks goes before every task
   * that is already planned. Only the place moves: the chain and scheduling still read `fixesMain` alone, so a tuning
   * task gets no special chain edge and holds no task.
   */
  fixesFirst(added: BacklogTaskRecord[], existing: BacklogTaskRecord[]): void {
    const fixes = added.filter((task) => task.fixesMain !== null || task.tunesChecks !== null);
    const first = existing.reduce((low, task) => Math.min(low, task.position), 1);
    fixes.forEach((task, index) => {
      task.position = first - fixes.length + index;
    });
  }

  find(tasks: BacklogTaskRecord[], slug: string): BacklogTaskRecord {
    const task = tasks.find((other) => other.slug === slug);
    if (task === undefined) throw new NotFoundException(`no task ${slug}`);
    return task;
  }

  /** The id of a milestone that still takes tasks, or null when none is given. */
  milestoneId(milestones: Milestone[], number: number | null | undefined): number | null {
    if (number === null || number === undefined) return null;
    const milestone = this.support.milestone(milestones, number);
    if (milestone.status === 'accepted') throw new ConflictException(`M${number} is accepted`);
    return milestone.id as number;
  }

  /**
   * The own tasks checked, then chained with every other task of the backlog by their files, then checked again with
   * the chained others, so an edge that closes a cycle refuses the action.
   */
  async chainChecked(
    backlog: Backlog,
    others: BacklogTaskRecord[],
    own: BacklogTaskRecord[],
    reads: Pick<BacklogWriters, 'milestones'>,
    milestones?: Milestone[],
  ): Promise<{ chained: ChainedBacklog; mine: BacklogTaskRecord[] }> {
    const scope = this.scope(backlog, others);
    checkTasks(own, scope);
    const chained = chainBacklog(
      [...others, ...own],
      milestones ?? (await reads.milestones(backlog.id as number)),
      await this.docs.of(backlog.repositories),
    );
    const mine = chained.tasks.slice(others.length);
    checkTasks(mine, { ...scope, others: chained.tasks.slice(0, others.length) });
    return { chained, mine };
  }

  /**
   * Refuses a task write that makes the active or a queued milestone need an unfinished task of a milestone that is not
   * active or queued before it, naming both. `before` is the tasks as read, so a break already stored stays as it is.
   */
  checkQueueOrder(milestones: Milestone[], before: BacklogTaskRecord[], chained: ChainedBacklog): void {
    const known = milestones.map((milestone) => ({ ...milestone, id: milestone.id as number }));
    const queue = known.filter(({ status }) => status === 'active' || status === 'queued').map(({ id }) => id);
    checkMilestoneOrder(known, chained.tasks, queue, before);
  }

  /**
   * Makes the chain again from the current order and saves the edges that changed, in the caller's write. A caller
   * that holds the tasks and the milestones as they are stored in this transaction hands them in, and they are not
   * read again.
   */
  async rechain(
    writers: BacklogWriters,
    backlog: Backlog,
    read?: { tasks: BacklogTaskRecord[]; milestones: Milestone[] },
  ): Promise<void> {
    const tasks = read?.tasks ?? (await writers.tasks(backlog.id as number));
    const { chained } = await this.chainChecked(backlog, tasks, [], writers, read?.milestones);
    await this.writeEdges(writers, chained, []);
  }

  writeEdges(writers: BacklogWriters, chained: ChainedBacklog, mine: BacklogTaskRecord[]): Promise<void> {
    return saveEdges(writers, chained, new Set(mine.map((task) => task.slug)));
  }

  private scope(backlog: Backlog, others: BacklogTaskRecord[]): TaskScope {
    return { repositories: backlog.repositories, readOnly: backlog.readOnly, others };
  }
}
