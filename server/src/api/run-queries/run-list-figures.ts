import { STEPS } from '../../contract/steps/steps';
import type { StepProgress } from '../../contract/views/run-progress';

const FLOW = STEPS.filter((step) => step !== 'done');

/** The bar's segment of one step word: done and skipped count as done, preparing and running as running, failed as blocked. */
function segmentOf(word: string | undefined): keyof StepProgress {
  if (word === 'done' || word === 'skipped') return 'done';
  if (word === 'preparing' || word === 'running') return 'running';
  if (word === 'failed') return 'blocked';
  return 'waiting';
}

/**
 * The runs-list bar from the stored step words (step -> newest row's status): over the flow's steps with code review
 * counted once, so the reviewers' rows are not read. Every other word, and a step with no row, is waiting.
 */
export function stepProgress(words: ReadonlyMap<string, string>): StepProgress {
  const bar: StepProgress = { done: 0, running: 0, waiting: 0, blocked: 0 };
  for (const step of FLOW) bar[segmentOf(words.get(step))] += 1;
  return bar;
}
