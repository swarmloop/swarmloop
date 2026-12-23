import type { StepResult } from '../../contract/step-contract';
import type { ModelStepContext } from '../../agent-step';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import type { AppConfig } from '../../../config/env/env';
import { ARTIFACTS } from '../../contract/artifacts';
import { imagesDir } from '../../../history/files/run-paths';
import type { PlanLaunch, PlanReads, PlanVisit } from '../visit-state';
import { askApproval } from './approval';

/**
 * The OK of the pictures the plan drew, asked through the one question path. A question that waits for the person
 * leaves the run waiting on it. The planner's own answer is recorded as the person's would be, and the visit repeats,
 * so the agent keeps a picture on an OK and redraws it on asked changes. The drawn result is stored with the ask, so
 * the run's record holds the renders and a later visit reads the drawings from it.
 */
export async function pictureApproval(
  deps: { subtasks: SubtaskOps | undefined; config: AppConfig },
  ctx: ModelStepContext,
  visit: PlanVisit,
  launch: PlanLaunch,
  reads: PlanReads,
): Promise<StepResult | null> {
  const approval = visit.environment?.design?.approval;
  const { run, startedAt } = ctx.opened;
  const drawn = launch.drawn();
  if (!deps.subtasks || drawn.length === 0 || (approval !== 'person' && approval !== 'planner')) return null;
  // Every question left from an earlier visit is answered by now, so a new ask is the only open one.
  if (reads.questions.trim()) await ctx.write(ARTIFACTS.questions, '');
  const ask = { run, approval, ops: deps.subtasks, imagesRoot: imagesDir(deps.config, run.key) };
  const asked = await askApproval(ask, drawn);
  if (asked.kind === 'none') return null;
  const outputs: StepResult['outputs'] = [{ artifact: ARTIFACTS.planResult, value: launch.result }];
  if (asked.kind === 'waiting') {
    return {
      route: { to: 'wait', reason: 'questions are open' },
      summary: `${startedAt} the pictures wait for an OK`,
      outputs,
    };
  }
  return {
    route: { to: 'jump', step: 'plan' },
    summary: `${startedAt} the planner answered the pictures`,
    outputs,
  };
}
