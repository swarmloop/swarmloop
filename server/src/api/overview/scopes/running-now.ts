import type { RunSummary } from '../../../contract/api';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { isPlanned } from '../../../contract/states/planned';
import { waitsOnWatchedMerge } from '../../../contract/states/waits';

/**
 * Whether a top-level run works now, or waits for its subtasks or for its watched merge: subtasks, stopped and planned
 * runs are left out, and so is a merge wait that is no longer active.
 */
export function isRunningTopLevel(row: RunSummary): boolean {
  if (row.parentKey || isPlanned(row.state, row.stateReason)) return false;
  if (row.state === 'working') return true;
  if (waitsOnWatchedMerge(row.state, row.stateReason)) return true;
  const code = row.stateReason?.code;
  return row.state === 'waiting' && (code === ERROR_CODES.SUBTASKS_RUNNING || code === ERROR_CODES.SUBTASK_WAITING);
}

export function byNewest(a: RunSummary, b: RunSummary): number {
  return a.createdAt === b.createdAt ? a.key.localeCompare(b.key) : a.createdAt < b.createdAt ? 1 : -1;
}
