import type { EventRepository } from '../../../history/documents/event.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { StepResult } from '../../contract/step-contract';
import type { RunRebase } from '../../run-rebase';
import type { StepContext } from '../../step-core';
import type { StepName } from '../../../contract/steps/steps';
import { REASON } from '../../../contract/states/run-state';
import { REBASE_COUNTER } from '../../../history/visits/loop-detail';
import { stopRoute } from '../../contract/route';
import { automaticRebase } from './automatic-rebase';
import { subtasksWait } from './subtasks-wait';

/**
 * The one automatic rebase for a merge conflict. The step whose visit found the conflict (`from`) runs its own stops
 * first, then asks this for the route: the limit stop, the wait while an epic's parts run, or the wait whose after-close
 * work moves the run and writes the rebase loop row.
 */
export async function moveOnConflict(input: {
  ctx: StepContext;
  runs: RunRepository;
  events: EventRepository;
  rebase: Pick<RunRebase, 'rebase' | 'subtasksIdle'>;
  halted: () => boolean;
  limit: number;
  from: StepName;
  notes: string[];
  /** What the code host said about the conflict; a head the move leaves in place goes to implement with it. */
  hostConflict?: string;
  outputs: StepResult['outputs'];
}): Promise<StepResult> {
  const { ctx, runs, events, rebase, notes } = input;
  const run = ctx.opened.run;
  if (run.attemptsPipeline >= input.limit) {
    const detail = `automatic rebase limit reached after ${run.attemptsPipeline} automatic rebases`;
    const line = `${ctx.opened.startedAt} ${[...notes, detail].filter(Boolean).join('\n')}`;
    return { route: stopRoute(REASON.loopLimit, line), summary: line, outputs: [], visit: { status: 'waiting' } };
  }
  if (!(await rebase.subtasksIdle(run))) {
    const { code, message, retryAt } = subtasksWait(ctx.clock.now());
    return {
      route: { to: 'wait', code, reason: message, retryAt },
      summary: `${ctx.opened.startedAt} ${message}\n${notes.join('\n')}`,
      outputs: [],
      visit: { status: 'waiting' },
    };
  }
  run.attemptsPipeline += 1;
  const attempt = run.attemptsPipeline;
  return {
    route: { to: 'wait', reason: 'automatic rebase' },
    summary: `${ctx.opened.startedAt} automatic rebase\n${notes.join('\n')}`,
    outputs: input.outputs,
    visit: { status: 'waiting' },
    afterClose: automaticRebase({
      ctx,
      runs,
      rebase,
      halted: input.halted,
      hostConflict: input.hostConflict,
      record: (to) =>
        events.recordLoop(run, REBASE_COUNTER, attempt, 'merge conflict: automatic rebase', {
          from: input.from,
          ...(to ? { to } : {}),
        }),
    }),
  };
}
