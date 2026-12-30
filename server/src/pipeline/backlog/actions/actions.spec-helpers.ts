import type { Clock } from '../../../core/clock';
import { BacklogActions } from './actions';
import type { BacklogActionSupport } from './action-support';
import type { BacklogDeletes } from './backlog-deletes';
import type { BacklogRequirementActions } from './requirement-actions';
import type { BacklogScopeActions } from './scope-actions';
import type { BacklogTaskActions } from './task-actions';
import type { TaskAttachments } from './task-attachments';
import type { TaskMoves } from './task-moves';
import type { BacklogQueries } from '../queries';
import { BacklogDecisionActions } from './decision-actions';
import { MilestoneAccept } from './milestones/accept';
import { MilestoneDeletes } from './milestones/deletes';
import { MilestoneMoves } from './milestones/moves';

/** The parts the action service is built from, the ones a spec builds the way the server wires them. */
export interface ActionParts {
  queries: BacklogQueries;
  clock: Clock;
  support: BacklogActionSupport;
  scope: BacklogScopeActions;
  taskActions: BacklogTaskActions;
  requirementActions: BacklogRequirementActions;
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
  requirementActions,
  moves,
  attachments,
  backlogDeletes,
}: ActionParts): BacklogActions {
  const milestoneMoves = new MilestoneMoves(queries, support, moves);
  return new BacklogActions(
    queries,
    clock,
    support,
    scope,
    taskActions,
    requirementActions,
    milestoneMoves,
    new MilestoneDeletes(queries, support, moves, milestoneMoves, attachments, clock),
    new MilestoneAccept(queries, support, clock),
    backlogDeletes,
    new BacklogDecisionActions(queries, support, clock),
  );
}
