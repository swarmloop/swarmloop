import { PLANNER_STEP, RETIRED_REVIEWERS } from '@contract/steps/steps';

const REVIEW_PREFIX = 'code-review-';

/** `code-review` is the review report's stored step; the code reviewer's is `code-review-code`, named by the prefix rule. */
const NAMED_STEPS = new Map<string, string>([
  ['code-review', 'review report'],
  ['code-review-report', 'review report'],
  ['merge-request', 'merge request'],
  [PLANNER_STEP, 'backlog planner'],
]);

const RETIRED: readonly string[] = RETIRED_REVIEWERS;

function retiredMark(retired: boolean): string {
  return retired ? ' (retired)' : '';
}

/** A step in words for a person: `requirements review`, `merge request`, `regressions review (retired)`. */
export function stepWordOf(step: string): string {
  const named = NAMED_STEPS.get(step);
  if (named !== undefined) return named;
  if (step.startsWith(REVIEW_PREFIX)) {
    const reviewer = step.slice(REVIEW_PREFIX.length);
    return `${reviewer} review${retiredMark(RETIRED.includes(reviewer))}`;
  }
  return step;
}

/** A stored reviewer in words for a person: `Requirements reviewer`, `Quality reviewer (retired)`. */
export function reviewerWordOf(reviewer: string, retired: boolean): string {
  return `${reviewer.charAt(0).toUpperCase()}${reviewer.slice(1)} reviewer${retiredMark(retired)}`;
}
