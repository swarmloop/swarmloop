import { describe, expect, it } from 'vitest';
import { REVIEW_STEPS } from '@contract/steps/steps';
import type { FlowView } from '@contract/api';
import { followedStep } from './followed-step';

const flow = (status: string, currentStep: string): FlowView => ({ status, currentStep }) as unknown as FlowView;

describe('followedStep', () => {
  it('shows no step for a done run', () => {
    expect(followedStep(flow('done', 'code-review'))).toBeNull();
  });

  it('shows the first reviewer while the run is in code review', () => {
    expect(followedStep(flow('running', 'code-review'))).toBe(REVIEW_STEPS[0]);
  });

  it('shows the current step otherwise', () => {
    expect(followedStep(flow('running', 'implement'))).toBe('implement');
  });
});
