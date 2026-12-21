import { planShapeError, type PlanResult } from '../../../../agent-result/definitions/plan/plan';
import { isSplit, taskErrors, unbounded, type TaskLimits } from '../../../plan/tasks';
import { mechanismErrors, type MechanismName } from './mechanism-errors';

/** What the server checks on a plan answer after its schema: the shape, which `needs` lifted for a subtask only, and the split. */
function shapeAndSplitErrors(value: PlanResult, limits: TaskLimits, subtask: boolean): string[] {
  if (subtask && value.needs?.length) {
    return [];
  }
  const shape = value.needs?.length ? planShapeError(value) : null;
  return [...(shape ? [shape] : []), ...(isSplit(value) ? taskErrors(value, unbounded(limits)) : [])];
}

/** The shape and split errors, and the mechanism check of the names the run's Mechanisms section lists. */
export function planErrors(
  value: PlanResult,
  limits: TaskLimits,
  subtask: boolean,
  mechanisms: MechanismName[] = [],
): string[] {
  return [...shapeAndSplitErrors(value, limits, subtask), ...mechanismErrors(value, mechanisms)];
}
