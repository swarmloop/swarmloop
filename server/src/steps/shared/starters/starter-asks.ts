import type { PlanChatEntry, PlanChatLog } from '../../../contract/backlog/plan-chat';
import { SUBTASK_ASKING_STEPS } from '../../implement/asking/question';

/**
 * The questions of a subtask's implement and implement-improve that its planner escalated and nobody answered yet,
 * oldest first. An escalation is closed once an answer entry for the step that asked is newer than it, except the
 * answer entry of an escalation (`answer-` and its key), which closes only what it marked taken: a question asked meanwhile stays open.
 */
export function asksForStarter(log: Pick<PlanChatLog, 'entries'>): PlanChatEntry[] {
  const escalated = new Set(
    log.entries.filter((entry) => entry.kind === 'escalation').map((entry) => `answer-${entry.key}`),
  );
  const answers = log.entries.filter((entry) => entry.kind === 'answer' && !escalated.has(entry.key));
  return log.entries
    .filter(
      (entry) =>
        entry.kind === 'escalation' &&
        entry.state === 'pending' &&
        entry.from !== undefined &&
        SUBTASK_ASKING_STEPS.includes(entry.from) &&
        !answers.some((answer) => answer.from === entry.from && answer.at >= entry.at),
    )
    .sort((a, b) => a.at.localeCompare(b.at));
}
