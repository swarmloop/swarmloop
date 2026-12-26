import { planImprove } from '../../agent-result/definitions/plan/improve';
import { resultPromptFor } from '../../agent-result/result-prompt';

export function planImproveFollowUp(resultText: string): string {
  return [
    'Check and correct the checklist in this message. Read the working directory when it has source files.',
    resultText,
  ].join('\n');
}

/** The prompt that finishes an interrupted plan-improve in the same chat, which already holds its result prompt. */
export function planImproveContinue(): string {
  return [
    'You were interrupted before the plan was checked. Finish it. Do not start over.',
    resultPromptFor(planImprove, planImprove.name),
  ].join('\n');
}

export function mergeTasks(count: number, limit: number): string {
  return `The plan has ${count} tasks and the limit is ${limit}. Merge tasks that belong together until the plan has at most ${limit} tasks.`;
}
