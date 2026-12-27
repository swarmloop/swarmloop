import type { Subtask } from '../../../contract/steps/subtask';
import { ARTIFACTS } from '../../contract/artifacts';
import type { StepResult } from '../../contract/step-contract';
import { keepAfter, keepGoneReason, keepLineText, type KeepLine } from '../../shared/prompts/keep-lines';
import type { PlanChange } from '../asking/starter-actions';

/** What a pass does to the keep lines: the document to write, when it changed, and one plan change for each line that went. */
interface KeptByPass {
  outputs: StepResult['outputs'];
  changes: PlanChange[];
}

/**
 * The keep lines the pass holds brought in line with the task list the pass writes: a task a starter answer or a merge
 * look dropped leaves each line that names it. A line no task can carry goes, and its plan change says why. The
 * document is written when the result differs from `written`, the lines as stored.
 */
export function followKeep(stored: Subtask[], tasks: Subtask[], lines: KeepLine[], written: KeepLine[]): KeptByPass {
  const { keep, gone } = keepAfter(lines, stored, tasks);
  const changes = gone.map((line) => ({
    taskId: line.tasks[0],
    reason: keepGoneReason(line),
    before: [keepLineText(line)],
    after: [],
  }));
  const changed = JSON.stringify(keep) !== JSON.stringify(written);
  return { outputs: changed ? [{ artifact: ARTIFACTS.keep, value: keep }] : [], changes };
}
