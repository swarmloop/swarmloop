import { STEPS } from '../../contract/steps/steps';
import type { RunSummary } from '../../contract/api';
import type { StepProgress } from '../../contract/views/run-progress';

const FLOW = STEPS.filter((step) => step !== 'done');

/** The flow's steps of a run by state: those before the current step are done, the current one runs, is blocked or waits by the shown state, and the rest wait. */
export function stepProgress(run: Pick<RunSummary, 'status' | 'currentStep' | 'state'>): StepProgress {
  if (run.status === 'done') return { done: FLOW.length, running: 0, waiting: 0, blocked: 0 };
  const at = FLOW.findIndex((step) => step === run.currentStep);
  const done = at < 0 ? 0 : at;
  const current = at < 0 ? 0 : 1;
  const progress = { done, running: 0, waiting: FLOW.length - done - current, blocked: 0 };
  if (run.state === 'working') progress.running = current;
  else if (run.state === 'failed') progress.blocked = current;
  else progress.waiting += current;
  return progress;
}
