import type { TaskRunState } from '../../../contract/steps/subtask';
import type { RunEntity } from '../../../history/entities';
import { storedState, type DerivedState, type StoredRow } from '../../../history/run-state';

/** A task's own run as its stored row gives it, as far as the task's shown status needs it. */
export function taskRunState(run: StoredRow & Pick<RunEntity, 'currentStep'>): TaskRunState {
  const { state, reason, outcome }: DerivedState = storedState(run);
  return { state, stateReason: reason, outcome, currentStep: run.currentStep };
}
