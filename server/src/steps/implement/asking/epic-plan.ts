import { ARTIFACTS } from '../../contract/artifacts';
import type { InputReader } from '../../contract/input-reader';
import type { StarterState } from './starter-actions';
import type { PlannerChange } from './planner-changes';

/** What the epic's plan documents hold that an answer of its planner acts on beside the task list. */
export type EpicPlan = Pick<StarterState, 'requirements' | 'keep' | 'mechanisms'>;

/** The epic's plan documents as stored: the requirement list, the kept capabilities and the mechanisms of its research. */
export async function readEpicPlan(reader: Pick<InputReader, 'reread'>, key: string): Promise<EpicPlan> {
  const research = await reader.reread(key, ARTIFACTS.researchResult);
  return {
    requirements: (await reader.reread(key, ARTIFACTS.requirementList)) ?? [],
    keep: (await reader.reread(key, ARTIFACTS.keep)) ?? [],
    mechanisms: research?.mechanisms ?? [],
  };
}

/** The changes the epic's planner stored for the pass to take. */
export async function readPlannerChanges(reader: InputReader, key: string): Promise<PlannerChange[]> {
  return (await reader.reread(key, ARTIFACTS.plannerChanges)) ?? [];
}
