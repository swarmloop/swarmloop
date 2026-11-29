import type { FlowView } from '@contract/api';
import type { RunState, StateReason } from '@contract/states/run-state';

/**
 * The flow after a command moved the run to `state`, until the next fetch brings the server's own view. What a person
 * may do stays as the server sent it: the dashboard decides no action from a state.
 */
export function inState(flow: FlowView, state: RunState, stateReason: StateReason | null = null): FlowView {
  return { ...flow, state, stateReason, outcome: null };
}
