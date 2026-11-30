import { REASON, type StateReason } from '../reasons/reason-words';
import type { RunState } from './run-state';

/** Whether a run is planned: a backlog task that has not started, a waiting run with the reason NOT_STARTED. The one test for it. */
export function isPlanned(state: RunState, reason: StateReason | null | undefined): boolean {
  return state === 'waiting' && reason?.code === REASON.notStarted;
}
