import { ConflictException, Injectable } from '@nestjs/common';
import { Clock } from '../../../../core/clock';
import { BacklogActionSupport, outcome, type Outcome, type PlannerContext } from '../action-support';
import type { BacklogTaskRecord } from '../../../../history/backlog/backlog.repository';
import { BacklogQueries } from '../../queries';
import { milestoneDeleteRefusal } from '../../scheduling/task-rules';
import { orderByQueue } from '../../scheduling/rules';
import { MilestoneMoves } from './moves';
import { claimAllOrRefuse } from '../task-claim';
import { TaskAttachments } from '../task-attachments';
import { TaskMoves } from '../task-moves';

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
 * Deletes a proposed or a queued milestone with its requirements and its tasks. The delete is one transaction: its
 * tasks are claimed and deleted as a batch, the milestones of its status group are linked again without it and the
 * file chain is made again, so the backlog is as consistent after the delete as after a move.
 */
@Injectable()
export class MilestoneDeletes {
  constructor(
    private readonly queries: BacklogQueries,
    private readonly support: BacklogActionSupport,
    private readonly moves: TaskMoves,
    private readonly milestoneMoves: MilestoneMoves,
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
      const group = orderByQueue(
        milestones
          .filter((other) => other.status === milestone.status)
          .map((other) => ({ ...other, id: other.id as number })),
      );
      const linked = await this.milestoneMoves.relink(
        writers,
        milestones,
        milestone.status,
        group.filter((other) => other.id !== milestone.id),
      );
      // The delete took the edges of its tasks away from the tasks that were chained behind them.
      await this.moves.rechain(writers, backlog, {
        tasks: withoutLinksTo(tasks, own),
        milestones: linked.filter((other) => other.id !== milestone.id),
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
