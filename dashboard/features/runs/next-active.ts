import type { RunSummary } from '@contract/api';
import type { StateReason } from '@contract/reasons/reason-words';
import type { RunState } from '@contract/states/run-state';
import { waitsOnMerge } from '@contract/states/waits';
import { nested } from '@contract/views/run-list';
import { byDay } from './run-days';

/** Whether a run's work is over: it is done, failed or stopped, or it waits only on its merge. */
export function workIsOver(state: RunState, reason: StateReason | null | undefined): boolean {
  return state === 'done' || state === 'failed' || state === 'stopped' || waitsOnMerge(state, reason);
}

/** The key of the run at the top of the list as the list shows it, skipping the run that just finished. */
export function nextActiveKey(rows: RunSummary[], now: number, finished: string): string | null {
  for (const day of byDay(nested(rows).tops, now)) {
    const run = day.runs.find((candidate) => candidate.key !== finished);
    if (run) {
      return run.key;
    }
  }
  return null;
}
