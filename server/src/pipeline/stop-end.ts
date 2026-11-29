import type { StateReason } from '../contract/run-state';
import { waitOf } from '../contract/waits';

/**
 * The stored end of a run that cannot go on for `code`: a wait when the table of waits has a row for the code,
 * a failure with that code otherwise.
 */
export function stopEnd(code: string, message: string): { status: 'waiting' | 'failed'; reason: StateReason } {
  return { status: waitOf(code) ? 'waiting' : 'failed', reason: { code, message } };
}
