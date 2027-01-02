import { keepOneActiveMilestone, milestonesWithTasks } from '../scheduling/rules';
import type { BacklogRepository } from '../../../history/backlog/backlog.repository';
import type { Clock } from '../../../core/clock';
import { BacklogActions } from './actions';
import type { BacklogActionSupport } from './action-support';
import type { BacklogDeletes } from './backlog-deletes';
import type { BacklogScopeActions } from './scope-actions';
import type { BacklogTaskActions } from './task-actions';
import type { TaskAttachments } from './task-attachments';
import type { TaskMoves } from './task-moves';
import type { BacklogQueries } from '../queries';
import { BacklogDecisionActions } from './decision-actions';
import { MilestoneAccept } from './milestone-accept';
import { MilestoneDeletes } from './milestone-deletes';

/** The parts the action service is built from, the ones a spec builds the way the server wires them. */
export interface ActionParts {
  queries: BacklogQueries;
  clock: Clock;
  support: BacklogActionSupport;
  scope: BacklogScopeActions;
  taskActions: BacklogTaskActions;
  moves: TaskMoves;
  attachments: TaskAttachments;
  backlogDeletes: BacklogDeletes;
}

/** The action service over the given parts, with its milestone parts built on the same queries, support and moves. */
export function actionsOver({
  queries,
  clock,
  support,
  scope,
  taskActions,
  moves,
  attachments,
  backlogDeletes,
}: ActionParts): BacklogActions {
  return new BacklogActions(
    queries,
    clock,
    support,
    scope,
    taskActions,
    new MilestoneDeletes(queries, support, moves, attachments, clock),
    new MilestoneAccept(queries, support, clock),
    backlogDeletes,
    new BacklogDecisionActions(queries, support, clock),
  );
}

/** What the scheduler's pass does to a backlog: the one rule for which milestone is active, applied to what is stored. */
export async function settleActive(backlogs: BacklogRepository, name: string): Promise<void> {
  const backlog = (await backlogs.findBacklog(name)) as { id: number };
  const milestones = await backlogs.milestones(backlog.id);
  const moves = keepOneActiveMilestone(
    milestones.map((milestone) => ({ ...milestone, id: milestone.id as number })),
    milestonesWithTasks(await backlogs.tasks(backlog.id)),
  );
  for (const move of moves) {
    const milestone = milestones.find((other) => other.id === move.id) as (typeof milestones)[number];
    await backlogs.saveMilestone({ ...milestone, status: move.status, queuedAfterId: move.queuedAfterId });
  }
}
