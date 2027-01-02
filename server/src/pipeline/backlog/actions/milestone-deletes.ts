import { ConflictException, Injectable } from '@nestjs/common';
import { Clock } from '../../../core/clock';
import { BacklogActionSupport, outcome, type Milestone, type Outcome, type PlannerContext } from './action-support';
import type { BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { BacklogQueries } from '../queries';
import { milestoneDeleteRefusal } from '../scheduling/task-rules';
import { keepOneActiveMilestone, milestonesWithTasks } from '../scheduling/rules';
import { claimAllOrRefuse } from './task-claim';
import { TaskAttachments } from './task-attachments';
import { TaskMoves } from './task-moves';

/** The tasks that stay after `gone` are deleted, as they are stored then: the delete took every link to a deleted task. */
function withoutLinksTo(tasks: BacklogTaskRecord[], gone: BacklogTaskRecord[]): BacklogTaskRecord[] {
  const slugs = new Set(gone.map((task) => task.slug));
  return tasks
    .filter((task) => !slugs.has(task.slug))
    .map((task) => ({
      ...task,
      depends: task.depends.filter((slug) => !slugs.has(slug)),
      chained: (task.chained ?? []).filter((slug) => !slugs.has(slug)),
    }));
}

/**
 * Deletes a queued or the active milestone with its tasks, when none of them has started. The delete is one transaction: its
 * tasks are claimed and deleted as a batch, the one rule for the active milestone is applied to the others and the
 * file chain is made again, so the backlog is consistent after the delete.
 */
@Injectable()
export class MilestoneDeletes {
  constructor(
    private readonly queries: BacklogQueries,
    private readonly support: BacklogActionSupport,
    private readonly moves: TaskMoves,
    private readonly attachments: TaskAttachments,
    private readonly clock: Clock,
  ) {}

  async deleteMilestone<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    number: number,
    context?: Context,
  ): Promise<Outcome<Context>> {
    const { who, backlog } = await this.support.owned(actor, name, context);
    const removals: (() => Promise<void>)[] = [];
    const change = await this.support.change(context, name, async (writers) => {
      const milestones = await writers.milestones(backlog.id as number);
      const milestone = this.support.milestone(milestones, number);
      const tasks = await writers.tasks(backlog.id as number);
      const refusal = milestoneDeleteRefusal(milestone, tasks);
      if (refusal !== null) throw new ConflictException(refusal);
      const own = tasks.filter((task) => task.milestoneId === milestone.id);
      await claimAllOrRefuse(
        writers,
        own.map((task) => ({ task, expected: task.revision ?? 0 })),
      );
      await writers.deleteTasks(own.map((task) => task.id as number));
      await writers.deleteMilestone(milestone.id as number);
      await writers.endDecisions(backlog.id as number, { milestone: number }, 'milestone deleted', this.clock.iso());
      const left = tasks.filter((task) => task.milestoneId !== milestone.id);
      // The milestone behind the deleted one takes its place in the queue, so the order of the others stays.
      const remaining = milestones
        .filter((other) => other.id !== milestone.id)
        .map((other) => ({
          ...other,
          id: other.id as number,
          queuedAfterId: other.queuedAfterId === milestone.id ? (milestone.queuedAfterId ?? null) : other.queuedAfterId,
        }));
      const moves = keepOneActiveMilestone(remaining, milestonesWithTasks(left));
      const linked: Milestone[] = [];
      for (const other of remaining) {
        const move = moves.find((candidate) => candidate.id === other.id);
        const stored = milestones.find((candidate) => candidate.id === other.id) as Milestone;
        const target = {
          status: move?.status ?? other.status,
          queuedAfterId: move ? move.queuedAfterId : (other.queuedAfterId ?? null),
        };
        const changed = target.status !== stored.status || target.queuedAfterId !== (stored.queuedAfterId ?? null);
        linked.push(changed ? await writers.saveMilestone({ ...stored, ...target }) : stored);
      }
      // The delete took the edges of its tasks away from the tasks that were chained behind them.
      await this.moves.rechain(writers, backlog, {
        tasks: withoutLinksTo(tasks, own),
        milestones: linked,
      });
      await this.support.record(
        writers,
        backlog.id as number,
        who,
        'delete milestone',
        { milestone: `M${number}`, tasks: own.map((task) => task.slug).join(', ') },
        context,
      );
      removals.push(...own.map((task) => () => this.attachments.removeAll(task)));
    });
    await this.support.afterCommit(context, removals);
    return outcome(this.queries, change, context);
  }
}
