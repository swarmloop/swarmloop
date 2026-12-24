import type { PlanResult } from '../../../agent-result/definitions/plan/plan';
import { SWARMLOOP_FILE } from '../../../environment/project/config';
import { itemFiles } from '../../shared/planning/answer-checks/item-files';

/**
 * Whether the plan's own items or tasks change the project's environment file, which adds the screens the plan may
 * draw: a page the screens lack is drawn only then.
 */
export function addsScreens(result: Pick<PlanResult, 'plan' | 'tasks'>): boolean {
  const named = [...result.plan.flatMap(itemFiles), ...result.tasks.flatMap((task) => task.files)];
  return named.some((file) => file.trim() === SWARMLOOP_FILE);
}
