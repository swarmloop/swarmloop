import type { SplitFields } from '../../agent-result/definitions/plan/split-fields';
import { completePlan, type PlanResult } from '../../agent-result/definitions/plan/plan';
import type { Requirement } from '../../contract/documents/requirement-list';
import type { ModelStepContext } from '../agent-step';
import { correctCoverage } from '../shared/planning/coverage-correction';
import type { CoverageUnit } from '../shared/requirement-reads/requirement-coverage';
import { planContinue } from './plan.prompts';
import { isSplit, planItemsFromTasks } from './tasks';
import type { PlanLaunch, PlanVisit } from './visit-state';

/** The plan items, or the tasks of a split, with the requirement ids each covers. A missing `covers` entry covers nothing. */
export function coverageUnits(value: SplitFields & { plan: string[]; covers?: string[][] }): CoverageUnit[] {
  if (isSplit(value)) {
    const lines = planItemsFromTasks(value.tasks);
    return value.tasks.map((task, index) => ({ item: lines[index], covers: task.covers ?? [] }));
  }
  return value.plan.map((item, index) => ({ item, covers: value.covers?.[index] ?? [] }));
}

/** The requirement list checked against the first plan; the agent is asked again for what it leaves out. */
export function checkedCoverage(
  ctx: ModelStepContext,
  visit: PlanVisit,
  launch: PlanLaunch,
  list: Requirement[],
): ReturnType<typeof correctCoverage<PlanResult>> {
  return correctCoverage(
    ctx,
    {
      mounts: visit.mounts,
      result: visit.asked,
      check: launch.check,
      instructionsFor: launch.instructionsFor,
      continuePrompt: planContinue(),
      read: (value) => completePlan(value as Partial<PlanResult>),
      listOf: () => list,
      unitsOf: coverageUnits,
    },
    launch.result,
  );
}
