import type { PlanReplyResult } from '../../../agent-result/definitions/plan/reply';
import type { PlannerChange, StarterAnswerResult } from '../../../agent-result/definitions/starter/answer';
import { applyStarterAnswer, type AppliedAnswer, type StarterState } from './starter-actions';

/** What taking one change did: the change, and what its answer did against the tasks its earlier changes left. */
interface TakenChange {
  change: PlannerChange;
  applied: AppliedAnswer;
}

/**
 * The reply of any turn as a part's answer: its decision, blank when it gives none, and its actions. Its reply text is
 * the reason of the actions, never the decision, so it writes no contract line. Null when it gives no action: no task
 * to add, change or drop, no new requirement and no decision.
 */
export function replyAnswer(reply: PlanReplyResult): StarterAnswerResult | null {
  const { addTask, changeTask, dropTask, requirements, contract, keep } = reply;
  const decision = reply.decision?.trim();
  if (!decision && ![addTask, changeTask, dropTask, requirements].some((given) => given?.length)) return null;
  return {
    decision: decision ?? '',
    reason: reply.reply.trim(),
    addTask,
    changeTask,
    dropTask,
    requirements,
    contract,
    keep,
  };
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
      spent: applied.spent,
    };
    done.push({ change, applied });
  }
  return { state: current, taken: done };
}

export type { PlannerChange };
