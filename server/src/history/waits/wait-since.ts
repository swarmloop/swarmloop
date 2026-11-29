import type { StateReason } from '../../contract/states/run-state';
import { waitOf } from '../../contract/states/waits';

/**
 * The record of a run that waits: what it waits on from the table of waits, and since when. `since` is the stored one
 * while the code stays, else the one the record carries, else `at`, the time the wait began.
 */
export function waitRecord(stored: StateReason | null, next: StateReason, at: string | undefined): StateReason {
  const on = next.on ?? waitOf(next.code)?.on;
  const since = stored?.code === next.code && stored.since ? stored.since : (next.since ?? at);
  return { ...next, ...(on ? { on } : {}), ...(since ? { since } : {}) };
}
