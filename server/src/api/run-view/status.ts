import type { RunEntity, StepStatEntity } from '../../history/entities';
import { isLoopStep } from '../../core/errors/pipeline-result';
import { readOutcome } from '../../history/run-state';
import type { RelaunchView } from '../../contract/commands/relaunch';
import { awaitsRelaunch } from './flow/relaunch';
import type { MergeOutcome } from '../../contract/states/run-state';
import { STEPS } from '../../contract/steps/steps';
import type { StepName } from '../../contract/steps/steps';

export function stepStatus(
  name: string,
  run: RunEntity,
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
  if (isLoopStep(name) && stat?.status === 'waiting') {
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
const parentLink = (run: RunEntity, keys: Map<number, string>): { parentKey?: string; taskId?: string } =>
  typeof run.parentRunId === 'number' && keys.has(run.parentRunId)
    ? { parentKey: keys.get(run.parentRunId), taskId: run.taskId ?? undefined }
    : {};

/** The merge outcome of a done run, left out until its merge requests have ended. */
export function mergeView(run: RunEntity): { merge?: MergeOutcome } {
  const merge = readOutcome(run.mergeOutcome);
  return merge ? { merge } : {};
}

/** What a run list row adds to the plain run: the parent link of a subtask and the merge outcome of a done run. */
export const listExtras = (
  run: RunEntity,
  keys: Map<number, string>,
): ReturnType<typeof parentLink> & ReturnType<typeof mergeView> => ({
  ...parentLink(run, keys),
  ...mergeView(run),
});

/** The subtask runs of each parent, by parent id. */
export function childrenByParent(runs: RunEntity[]): Map<number, RunEntity[]> {
  const byParent = new Map<number, RunEntity[]>();
  for (const run of runs) {
    if (typeof run.parentRunId === 'number') {
      byParent.set(run.parentRunId, [...(byParent.get(run.parentRunId) ?? []), run]);
    }
  }
  return byParent;
}
