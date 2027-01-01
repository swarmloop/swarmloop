import type { RunRow } from '../../history/runs/reads/listed-runs';
import { readOutcome } from '../../history/run-state';
import type { MergeOutcome } from '../../contract/states/run-state';

export { latest } from '../../history/documents/latest-document';

/** Set on a subtask only: its parent's key and its task id. */
const parentLink = (run: RunRow, keys: Map<number, string>): { parentKey?: string; taskId?: string } =>
  typeof run.parentRunId === 'number' && keys.has(run.parentRunId)
    ? { parentKey: keys.get(run.parentRunId), taskId: run.taskId ?? undefined }
    : {};

/** The merge outcome of a done run, left out until its merge requests have ended. */
export function mergeView(run: RunRow): { merge?: MergeOutcome } {
  const merge = readOutcome(run.mergeOutcome);
  return merge ? { merge } : {};
}

/** What a run list row adds to the plain run: the parent link of a subtask and the merge outcome of a done run. */
export const listExtras = (
  run: RunRow,
  keys: Map<number, string>,
): ReturnType<typeof parentLink> & ReturnType<typeof mergeView> => ({
  ...parentLink(run, keys),
  ...mergeView(run),
});
