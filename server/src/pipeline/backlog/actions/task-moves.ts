import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { MoveItemBody } from '../../../contract/commands/backlog-actions';
import { Clock } from '../../../core/clock';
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
import { saveEdges, chainBacklog, type ChainedBacklog } from '../scheduling/file-chain';
import { claimOrRefuse } from './task-claim';
import {
  checkNotSettled,
  checkNotStartedForChange,
  checkRunnable,
  checkTasks,
  type TaskScope,
} from '../scheduling/task-rules';

/** Where a task goes: its milestone and its place in the plan order, and the lookups the actions on tasks share. */
@Injectable()
export class TaskMoves {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly queries: BacklogQueries,
    private readonly clock: Clock,
    private readonly support: BacklogActionSupport,
  ) {}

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
    const milestoneId = this.milestoneId(await reads.milestones(backlog.id as number), body.milestone);
    checkRunnable({ ...task, milestoneId });
    const others = existing.filter((other) => other.slug !== slug);
    const { chained, mine } = await this.chainChecked(backlog, others, [{ ...task, milestoneId }], reads);
    await this.support.write(context, async (writers) => {
      await claimOrRefuse(writers, task, task.revision ?? 0);
      await writers.saveTask(mine[0]);
      await this.writeEdges(writers, backlog, chained, mine, who);
      await this.support.record(
        writers,
        backlog.id as number,
        who,
        'move item',
        { task: slug, milestone: `M${body.milestone}` },
        context,
      );
    });
    return outcome(this.queries, name, context);
  }

  /** In the planner's hands, a task that fixes a red main goes before every task that is already planned. */
  fixesFirst(added: BacklogTaskRecord[], existing: BacklogTaskRecord[]): void {
    const fixes = added.filter((task) => task.fixesMain !== null);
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
   * the chained others, so an edge that closes a cycle through a requirement refuses the action.
   */
  async chainChecked(
    backlog: Backlog,
    others: BacklogTaskRecord[],
    own: BacklogTaskRecord[],
    reads: Pick<BacklogWriters, 'requirements' | 'milestones'>,
  ): Promise<{ chained: ChainedBacklog; mine: BacklogTaskRecord[] }> {
    const scope = await this.scope(backlog, others, reads);
    checkTasks(own, scope);
    const chained = chainBacklog([...others, ...own], await reads.milestones(backlog.id as number));
    const mine = chained.tasks.slice(others.length);
    checkTasks(mine, { ...scope, others: chained.tasks.slice(0, others.length) });
    return { chained, mine };
  }

  writeEdges(
    writers: BacklogWriters,
    backlog: Backlog,
    chained: ChainedBacklog,
    mine: BacklogTaskRecord[],
    who: string,
  ): Promise<void> {
    const edit = { backlogId: backlog.id as number, who, at: this.clock.iso() };
    return saveEdges(writers, chained, new Set(mine.map((task) => task.slug)), edit);
  }

  private async scope(
    backlog: Backlog,
    others: BacklogTaskRecord[],
    reads: Pick<BacklogWriters, 'requirements'> = this.backlogs,
  ): Promise<TaskScope> {
    const requirements = await reads.requirements(backlog.id as number);
    return { repositories: backlog.repositories, refs: requirements.map(({ ref }) => ref), others };
  }
}
