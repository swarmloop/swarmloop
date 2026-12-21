import type { PlanResult } from '../../agent-result/definitions/plan/plan';
import type { ModelStepContext } from '../agent-step';
import { ARTIFACTS } from '../contract/artifacts';
import type { StepResult } from '../contract/step-contract';
import { renderQuestions } from '../research/record';
import type { PlanVisit } from './visit-state';

/** The wait of a run that is not a subtask and has questions for a person. */
export function waitingForAnswers(ctx: ModelStepContext, visit: PlanVisit, result: PlanResult): StepResult | null {
  const questionText = visit.subtask ? '' : renderQuestions(result.questions);
  if (!questionText) return null;
  return {
    route: { to: 'wait', reason: 'questions are open' },
    summary: `${ctx.opened.startedAt} plan waiting\n${questionText.trimEnd()}`,
    outputs: [
      { artifact: ARTIFACTS.questions, value: questionText },
      { artifact: ARTIFACTS.planResult, value: result },
    ],
  };
}
