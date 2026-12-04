import { REVIEW_STEPS } from '@contract/steps/steps';
import type { FlowView } from '@contract/api';

/** The step a run page shows while its path names none: none for a done run, the first reviewer in code review, else the current step. */
export function followedStep(flow: FlowView): string | null {
  if (flow.status === 'done') {
    return null;
  }
  return flow.currentStep === 'code-review' ? REVIEW_STEPS[0] : flow.currentStep;
}
