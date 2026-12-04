import type { PlanResult } from '../../../agent-result/definitions/plan/plan';
import type { StepResult } from '../../contract/step-contract';
import type { ModelStepContext } from '../../agent-step';
import type { ScreenCapture } from '../../shared/screens/screen-capture';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import type { AppConfig } from '../../../config/env/env';
import { ARTIFACTS } from '../../contract/artifacts';
import { imagesDir } from '../../../history/files/run-paths';
import { planItemParts } from '../../../contract/documents/plan-item';
import type { PlanLaunch, PlanReads, PlanVisit } from '../visit-state';
import { mockupRender } from './draw';
import { askApproval } from './approval';
import { renderReferences } from './references';

/** Renders the committed mockups of the screens the plan touches, for the steps after it. */
export async function references(
  capture: ScreenCapture,
  ctx: ModelStepContext,
  visit: PlanVisit,
  result: PlanResult,
  items: string[],
): Promise<string[]> {
  const render = mockupRender(capture, ctx, visit);
  if (!render) return [];
  const files = items.flatMap((item) => planItemParts(item).files);
  return renderReferences(
    render,
    files,
    (result.mockups ?? []).map((mockup) => mockup.screen),
  );
}

/**
 * The OK of the screens the plan drew, asked through the one question path. A question that waits for the person
 * leaves the run waiting on it. The planner's own answer is recorded as the person's would be, and the visit repeats,
 * so the agent keeps the mockup on an OK and redraws it on asked changes.
 */
export async function mockupApproval(
  deps: { subtasks: SubtaskOps | undefined; config: AppConfig },
  ctx: ModelStepContext,
  visit: PlanVisit,
  launch: PlanLaunch,
  reads: PlanReads,
): Promise<StepResult | null> {
  const approval = visit.environment?.design?.approval;
  const { run, startedAt } = ctx.opened;
  const asks = launch.drawn().some(({ mockup }) => mockup.change !== 'small');
  if (!deps.subtasks || !asks || (approval !== 'person' && approval !== 'planner')) return null;
  // Every question left from an earlier visit is answered by now, so a new ask is the only open one.
  if (reads.questions.trim()) await ctx.write(ARTIFACTS.questions, '');
  const ask = { run, approval, ops: deps.subtasks, imagesRoot: imagesDir(deps.config, run.key) };
  const asked = await askApproval(ask, launch.drawn());
  if (asked.kind === 'none') return null;
  if (asked.kind === 'waiting') {
    return {
      route: { to: 'wait', reason: 'questions are open' },
      summary: `${startedAt} the mockups wait for an OK`,
      outputs: [],
    };
  }
  return {
    route: { to: 'jump', step: 'plan' },
    summary: `${startedAt} the planner answered the mockups`,
    outputs: [],
  };
}
