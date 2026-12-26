import type { StarterAnswerResult } from '../../../agent-result/definitions/starter/answer';
import { applyStarterAnswer, type AppliedAnswer, type StarterState } from './starter-actions';

/** A change a turn of the epic's planner made outside the pass, stored until the pass takes it. `key` names the event. */
export interface PlannerChange {
  key: string;
  at: string;
  /** Who asked for it, in the words of the plan revision's reason. */
  source: string;
  answer: StarterAnswerResult;
}

/** What taking one change did: the change, and what its answer did against the tasks its earlier changes left. */
interface TakenChange {
  change: PlannerChange;
  applied: AppliedAnswer;
}

/** The stored changes without the ones already taken, and without an earlier copy of this change's event, then the change. */
export function withPendingChange(
  pending: readonly PlannerChange[],
  taken: readonly string[],
  change: PlannerChange,
): PlannerChange[] {
  return [...untaken(pending, taken).filter((item) => item.key !== change.key), change];
}

/** The changes whose key is not in the taken list, in the order they were stored. */
export function untaken(pending: readonly PlannerChange[], taken: readonly string[]): PlannerChange[] {
  return pending.filter((change) => !taken.includes(change.key));
}

/**
 * The untaken changes applied in order through `applyStarterAnswer`: each one is checked against the tasks, contract,
 * requirements and kept capabilities its earlier changes left, and a refused one leaves its decision alone.
 */
export function withPending(
  state: StarterState,
  pending: readonly PlannerChange[],
  taken: readonly string[],
  at: string,
): { state: StarterState; taken: TakenChange[] } {
  let current = state;
  const done: TakenChange[] = [];
  for (const change of untaken(pending, taken)) {
    const applied = applyStarterAnswer(current, change.answer, at, change.source);
    current = {
      ...current,
      contract: applied.contract,
      tasks: applied.tasks,
      requirements: applied.requirements,
      keep: applied.keep,
    };
    done.push({ change, applied });
  }
  return { state: current, taken: done };
}
