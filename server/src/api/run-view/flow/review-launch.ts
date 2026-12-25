import type { RunRow } from '../../../history/runs/reads/listed-runs';
import type { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import type { LaunchState } from '../../../history/documents/step-event-reads';
import type { StepEventLog } from '../../../history/documents/step-event.log';

/** What the chips read of a reviewer's or the report's launch: its stored events and the call rows its attempt opened. */
export interface ReviewReads {
  events: Pick<StepEventLog, 'launchState'>;
  calls: Pick<AgentCallRepository, 'rowsOfAttemptStep'>;
}

/** What the flow reads of every reviewer at once: the launch of one step, and which reviewers launched in any known attempt. */
export type FlowReads = ReviewReads & { events: Pick<StepEventLog, 'launchState' | 'launchedSteps'> };

/** Where a reviewer or the report stands in the attempt that runs now: its launch events. */
interface ReviewLaunch {
  state: LaunchState;
}

/** The launch of `step` in `attempt` (the run's active one by default), from its stored events. */
export async function reviewLaunch(
  reads: ReviewReads,
  run: RunRow,
  step: string,
  attempt: string | null = run.activeAttempt,
): Promise<ReviewLaunch> {
  if (attempt === null) {
    return { state: 'none' };
  }
  return { state: await reads.events.launchState(run.id, step, attempt) };
}

/** True when a call row exists for the run's active attempt and `step`: the agent was admitted, and its launch may not be stored yet. */
export async function reviewAdmitted(reads: ReviewReads, run: RunRow, step: string): Promise<boolean> {
  if (run.activeAttempt === null) {
    return false;
  }
  return (await reads.calls.rowsOfAttemptStep(run.activeAttempt, step)).length > 0;
}
