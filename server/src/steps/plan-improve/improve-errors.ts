import type { Subtask } from '../../contract/steps/subtask';
import type { Requirement } from '../../contract/documents/requirement-list';
import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';
import type { PlanImproveResult } from '../../agent-result/definitions/plan/improve';
import { isSplit, startedTasks, taskErrors, type TaskLimits } from '../plan/tasks';
import { readOnlyErrors } from '../shared/planning/answer-checks/plan-errors';
import { alsoPlaceErrors, mechanismErrors } from '../shared/planning/answer-checks/mechanism-errors';
import { mergeRequirements } from '../shared/requirement-reads/requirement-coverage';
import { addedTasksErrors } from './tasks';

/**
 * What the server checks on a plan-improve answer after its schema: started tasks stay, the split, the list, and the files
 * of the plan and of the tasks not started that name a read-only repository. A started task keeps its files as stored, so
 * it is left out of the read-only check.
 */
export function improveErrors(
  value: PlanImproveResult,
  limits: TaskLimits,
  list: Requirement[] | null | undefined,
  stored: { tasks: Subtask[]; contract: string; mechanisms: Mechanism[]; names: string[]; readOnly: string[] },
): string[] {
  const started = new Set(startedTasks(stored.tasks).map((task) => task.id));
  const notStarted = value.tasks.filter((task) => !started.has(task.id));
  return [
    ...addedTasksErrors(stored.tasks, stored.contract, value, stored.names),
    ...(isSplit(value) ? taskErrors(value, limits) : []),
    ...mechanismErrors(value, stored.mechanisms),
    ...alsoPlaceErrors(value, stored.mechanisms, stored.names),
    ...(list ? mergeRequirements(list, value.requirements ?? []).problems : []),
    ...readOnlyErrors(value.plan, notStarted, stored.readOnly),
  ];
}
