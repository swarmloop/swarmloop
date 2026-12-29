import type { Subtask } from '../../contract/steps/subtask';
import type { Requirement } from '../../contract/documents/requirement-list';
import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';
import type { PlanImproveResult } from '../../agent-result/definitions/plan/improve';
import { isSplit, taskErrors, type TaskLimits } from '../plan/tasks';
import { alsoPlaceErrors, mechanismErrors } from '../shared/planning/answer-checks/mechanism-errors';
import { mergeRequirements } from '../shared/requirement-reads/requirement-coverage';
import { addedTasksErrors } from './tasks';

/** What the server checks on a plan-improve answer after its schema: started tasks stay, the split, the list. */
export function improveErrors(
  value: PlanImproveResult,
  limits: TaskLimits,
  list: Requirement[] | null | undefined,
  stored: { tasks: Subtask[]; contract: string; mechanisms: Mechanism[]; names: string[] },
): string[] {
  return [
    ...addedTasksErrors(stored.tasks, stored.contract, value, stored.names),
    ...(isSplit(value) ? taskErrors(value, limits) : []),
    ...mechanismErrors(value, stored.mechanisms),
    ...alsoPlaceErrors(value, stored.mechanisms, stored.names),
    ...(list ? mergeRequirements(list, value.requirements ?? []).problems : []),
  ];
}
