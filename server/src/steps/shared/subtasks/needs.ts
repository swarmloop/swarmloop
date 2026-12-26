import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import type { Subtask } from '../../../contract/steps/subtask';
import type { StepResult } from '../../contract/step-contract';
import { ARTIFACTS } from '../../contract/artifacts';
import type { Need } from '../../../agent-result/definitions/plan/research';
import { parseNeeds } from '../../../agent-result/legacy/needs';

export type { Need };

/** The stored body of the needs. An empty list is an empty body. */
export function renderNeeds(needs: Need[]): string {
  return needs.length === 0 ? '' : `needs:\n${needs.map((need) => `- ${need.id}: ${need.what}`).join('\n')}\n`;
}

/** What `needsWait` and the parent's pass say a task waits for: each sibling by its title, or by its id when the list has none. */
export function needsReason(needs: Need[], tasks: Pick<Subtask, 'id' | 'title'>[]): string {
  const nameOf = (id: string): string => tasks.find((task) => task.id === id)?.title || id;
  return needs.map((need) => `waiting for ${nameOf(need.id)} (${need.what})`).join('; ');
}

/** The result of the step that asked: the subtask waits, nothing is committed and nothing fails. The parent's pass acts on the stored needs. */
export function needsWait(startedAt: string, needs: Need[], tasks: Pick<Subtask, 'id' | 'title'>[]): StepResult {
  const reason = needsReason(needs, tasks);
  return {
    route: { to: 'wait', code: ERROR_CODES.SUBTASK_WAITING, reason },
    summary: `${startedAt} ${reason}`,
    outputs: [{ artifact: ARTIFACTS.needs, value: renderNeeds(needs) }],
  };
}

/**
 * The needs a subtask's run holds. Research and plan both write `needs`, and the server clears it, so the object of a
 * stored result counts only while the stored body is what it rendered; any other body is read as it was written.
 */
export function storedNeeds(needsBody: string, results: ({ needs?: Need[] } | null)[]): Need[] {
  if (!needsBody.trim()) return [];
  const own = results.find((result) => result?.needs && needsBody === renderNeeds(result.needs));
  return own?.needs ?? parseNeeds(needsBody);
}
