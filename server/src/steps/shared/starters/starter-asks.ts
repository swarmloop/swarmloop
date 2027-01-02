import type { PlanChatEntry, PlanChatLog } from '../../../contract/backlog/plan-chat';
import { SUBTASK_ASKING_STEPS } from '../../implement/asking/question';

/**
 * The questions of a subtask's implement and implement-improve that its planner escalated and nobody answered yet,
 * oldest first. An answer entry that lists the escalations it closes (`closes`) closes those, also before they are
 * marked taken, and no newer one; any other answer entry of the asking step closes the escalations older than itself.
 */
export function asksForStarter(log: Pick<PlanChatLog, 'entries'>): PlanChatEntry[] {
  const answers = log.entries.filter((entry) => entry.kind === 'answer');
  const closedBy = (answer: PlanChatEntry, ask: PlanChatEntry) =>
    answer.closes ? answer.closes.includes(ask.key) : answer.from === ask.from && answer.at >= ask.at;
  return log.entries
    .filter(
      (entry) =>
        entry.kind === 'escalation' &&
        entry.state === 'pending' &&
        entry.from !== undefined &&
        SUBTASK_ASKING_STEPS.includes(entry.from) &&
        !answers.some((answer) => closedBy(answer, entry)),
    )
    .sort((a, b) => a.at.localeCompare(b.at));
}
