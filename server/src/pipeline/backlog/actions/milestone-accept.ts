import { Injectable } from '@nestjs/common';
import { Clock } from '../../../core/clock';
import { outcome, BacklogActionSupport, type Outcome, type PlannerContext } from './action-support';
import { BacklogQueries } from '../queries';
import { checkTransition, checkWorkDone, keepOneActiveMilestone, milestonesWithTasks } from '../scheduling/rules';

/**
 * Accepting is the planner's, and only when the milestone's work is done; the milestone queued behind
 * this one starts in the same write by the one rule for the active milestone, and the decisions that hold until it end in that write too.
 */
@Injectable()
export class MilestoneAccept {
  constructor(
    private readonly queries: BacklogQueries,
    private readonly support: BacklogActionSupport,
    private readonly clock: Clock,
  ) {}

  async acceptMilestone<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    number: number,
    context?: Context,
  ): Promise<Outcome<Context>> {
    const { who, backlog } = await this.support.owned(actor, name, context);
    const milestones = await this.support.reads(context).milestones(backlog.id as number);
    const milestone = this.support.milestone(milestones, number);
    checkTransition(milestone.status, 'accepted');
    const reads = this.support.reads(context);
    const own = <Row extends { milestoneId: number | null }>(rows: Row[]) =>
      rows.filter((row) => row.milestoneId === milestone.id);
    const tasks = await reads.tasks(backlog.id as number);
    checkWorkDone(number, own(tasks));
    const moves = keepOneActiveMilestone(
      milestones.map((other) => ({
        ...other,
        id: other.id as number,
        status: other.id === milestone.id ? ('accepted' as const) : other.status,
      })),
      milestonesWithTasks(tasks),
    );
    const change = await this.support.change(context, name, async (writers) => {
      await writers.saveMilestone({ ...milestone, status: 'accepted' });
      for (const move of moves) {
        const moved = milestones.find((other) => other.id === move.id) as (typeof milestones)[number];
        await writers.saveMilestone({ ...moved, status: move.status, queuedAfterId: move.queuedAfterId });
      }
      await writers.endDecisions(backlog.id as number, { milestone: number }, 'milestone accepted', this.clock.iso());
      await this.support.record(
        writers,
        backlog.id as number,
        who,
        'accept milestone',
        { milestone: `M${number}` },
        context,
      );
    });
    return outcome(this.queries, change, context);
  }
}
