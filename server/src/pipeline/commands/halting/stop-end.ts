import type { StateReason } from '../../../contract/states/run-state';
import { waitOrFail } from '../../../contract/states/waits';
import { reasonText } from '../../../steps/contract/route';

/**
 * The stored end of a run that cannot go on for `code`: a wait when the table of waits has a row for the code,
 * a failure with that code otherwise. The reason text names who acts on a wait, as the step routes do.
 */
export function stopEnd(code: string, message: string): { status: 'waiting' | 'failed'; reason: StateReason } {
  return { status: waitOrFail(code).status, reason: { code, message: reasonText(code, message) } };
}
