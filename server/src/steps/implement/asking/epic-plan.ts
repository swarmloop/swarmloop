import { ARTIFACTS } from '../../contract/artifacts';
import type { InputReader } from '../../contract/input-reader';
import type { StarterState } from './starter-actions';
import { withPending, type PlannerChange } from './planner-changes';

/** What the epic's plan documents hold that an answer of its planner acts on beside the task list. */
export type EpicPlan = Pick<StarterState, 'requirements' | 'keep' | 'mechanisms'>;

/** The epic as its planner's next change sees it: its tasks after the changes that wait for the pass, and those changes. */
export interface EpicRead {
  state: StarterState;
  pending: PlannerChange[];
  taken: string[];
  /** The names of the epic's repositories that are read only, which an answer may not change the files of. */
  readOnly: string[];
}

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
export async function readPlannerChanges(reader: Pick<InputReader, 'reread'>, key: string): Promise<PlannerChange[]> {
  return (await reader.reread(key, ARTIFACTS.plannerChanges)) ?? [];
}

/** The stored changes and the keys of those the pass took. */
export async function readStoredChanges(
  reader: Pick<InputReader, 'reread'>,
  key: string,
): Promise<Pick<EpicRead, 'pending' | 'taken'>> {
  const pending = await readPlannerChanges(reader, key);
  const taken = JSON.parse((await reader.reread(key, ARTIFACTS.starterTaken)) || '[]') as string[];
  return { pending, taken };
}

/**
 * The epic every turn of its planner checks a reply against: the given tasks, contract, docs and ended ids, the plan
 * documents, and the changes the pass did not take yet applied in order.
 */
export async function readEpic(
  reader: Pick<InputReader, 'reread'>,
  key: string,
  start: Pick<StarterState, 'tasks' | 'contract' | 'docs' | 'spent'> & Pick<EpicRead, 'readOnly'>,
  at: string,
): Promise<EpicRead> {
  const { readOnly, ...given } = start;
  const plan = await readEpicPlan(reader, key);
  const { pending, taken } = await readStoredChanges(reader, key);
  return {
    state: withPending({ ...given, ...plan, asker: 'planner' }, pending, taken, at).state,
    pending,
    taken,
    readOnly,
  };
}
