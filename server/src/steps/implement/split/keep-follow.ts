import type { Subtask } from '../../../contract/steps/subtask';
import { ARTIFACTS } from '../../contract/artifacts';
import type { StepContext } from '../../step-core';
import type { StepResult } from '../../contract/step-contract';
import { keepAfter, keepGoneReason, keepLineText } from '../../shared/prompts/keep-lines';
import type { PlanChange } from '../asking/starter-actions';

/** What a pass does to the keep lines: the document to write, when it changed, and one plan change for each line that went. */
interface KeptByPass {
  outputs: StepResult['outputs'];
  changes: PlanChange[];
}

/**
 * The stored keep lines brought in line with the task list the pass writes: a task a starter answer or a merge look
 * dropped leaves each line that names it. A line no task can carry goes, and its plan change says why.
 */
export async function followKeep(ctx: StepContext, stored: Subtask[], tasks: Subtask[]): Promise<KeptByPass> {
  const lines = (await ctx.reread(ARTIFACTS.keep)) ?? [];
  const { keep, gone } = keepAfter(lines, stored, tasks);
  const changes = gone.map((line) => ({
    taskId: line.tasks[0],
    reason: keepGoneReason(line),
    before: [keepLineText(line)],
    after: [],
  }));
  const changed = JSON.stringify(keep) !== JSON.stringify(lines);
  return { outputs: changed ? [{ artifact: ARTIFACTS.keep, value: keep }] : [], changes };
}
