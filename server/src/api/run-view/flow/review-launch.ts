import { agentDecision } from '../../../contract/readable-log/agent';
import type { RunEntity } from '../../../history/entities';
import type { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import type { LaunchState, StepEventLog } from '../../../history/documents/step-event.log';

/** What the chips read of a reviewer's or the report's launch: its stored events and the call rows its attempt opened. */
export interface ReviewReads {
  events: Pick<StepEventLog, 'launchState' | 'agentText'>;
  calls: Pick<AgentCallRepository, 'rowsOfAttemptStep'>;
}

/** Where a reviewer or the report stands in the attempt that runs now: its launch events, and whether a call row was admitted. */
export interface ReviewLaunch {
  state: LaunchState;
  /** A call row exists for the attempt, and no launch has been stored yet. */
  admitted: boolean;
}

/** The launch of `step` in `attempt` (the run's active one by default), from stored events and call rows. */
export async function reviewLaunch(
  reads: ReviewReads,
  run: RunEntity,
  step: string,
  attempt: string | null = run.activeAttempt,
): Promise<ReviewLaunch> {
  if (attempt === null) {
    return { state: 'none', admitted: false };
  }
  const state = await reads.events.launchState(run.id, step, attempt);
  return { state, admitted: state === 'none' && (await reads.calls.rowsOfAttemptStep(attempt, step)).length > 0 };
}

/** The decision in what the agent of `step` said in `attempt`. */
export async function reviewDecision(
  reads: ReviewReads,
  run: RunEntity,
  step: string,
  attempt: string | null,
): Promise<'ok' | 'return' | null> {
  return attempt === null ? null : agentDecision((await reads.events.agentText(run.id, step, attempt)).join('\n'));
}
