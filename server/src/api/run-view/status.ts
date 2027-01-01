import type { StepStatEntity } from '../../history/entities';
import type { RunRow } from '../../history/runs/reads/listed-runs';
import { isLoopStep } from '../../core/errors/pipeline-result';
import { readOutcome } from '../../history/run-state';
import { isWaiting } from '../../history/stats/finished';
import type { RelaunchView } from '../../contract/commands/relaunch';
import { awaitsRelaunch } from '../../pipeline/relaunch';
import type { MergeOutcome } from '../../contract/states/run-state';
import { STEPS } from '../../contract/steps/steps';
import type { StepName } from '../../contract/steps/steps';

export function stepStatus(
  name: string,
  run: RunRow,
  stat: StepStatEntity | undefined,
  relaunch?: RelaunchView,
): string {
  if (name === 'done') {
    return run.status === 'done' ? 'done' : 'idle';
  }
  if (name === run.currentStep) {
    return run.status === 'done' ? 'done' : run.status;
  }
  if (awaitsRelaunch(name, stat, relaunch)) {
    return stat ? 'again' : 'idle';
  }
  if (stat?.status === 'skipped') {
    return 'skipped';
  }
  if (isLoopStep(name) && isWaiting(stat?.status)) {
    return 'returned';
  }
  const current = STEPS.indexOf(run.currentStep as StepName);
  const index = STEPS.indexOf(name as StepName);
  if (index < current || stat) {
    return 'done';
  }
  return 'idle';
}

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
