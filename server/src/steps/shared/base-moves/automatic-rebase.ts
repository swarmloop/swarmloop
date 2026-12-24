import { ConflictException } from '@nestjs/common';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { RunRebase } from '../../run-rebase';
import type { StepContext } from '../../step-core';
import type { StepResult } from '../../contract/step-contract';
import { ARTIFACTS } from '../../contract/artifacts';
import { writeRunState } from '../../../history/run-state';
import { isHostOutage } from '../../../core/errors/swarmloop-error';
import { reasonText } from '../../contract/route';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { subtasksWait } from './subtasks-wait';

/** What runs once the visit that asked for an automatic rebase is closed: the rebase itself, and the waits and blocks it can end in. */
export function automaticRebase(input: {
  ctx: StepContext;
  runs: RunRepository;
  rebase: Pick<RunRebase, 'rebase'>;
  halted: () => boolean;
  /** What the code host said about the conflict; a head the move leaves in place goes to implement with it. */
  hostConflict?: string;
  /** Called once when the move ends, with the step the run went to, or null when it did not end in a step. */
  record?: (to: string | null) => Promise<void>;
}): NonNullable<StepResult['afterClose']> {
  const { ctx, runs, rebase } = input;
  const run = ctx.opened.run;
  return async (ended) => {
    if (input.halted()) {
      await input.record?.(null);
      return { ...ended, message: 'automatic rebase cancelled by Stop' };
    }
    let next: Awaited<ReturnType<typeof rebase.rebase>>;
    try {
      next = await rebase.rebase(run.key, false, false, false, false, input.hostConflict ?? null);
    } catch (error) {
      if (isHostOutage(error)) {
        await runs.change(run.key, (fresh) => {
          writeRunState(fresh, {
            status: 'waiting',
            reason: { code: ERROR_CODES.HOST_UNAVAILABLE, message: error.message, retryAt: error.retryAt },
            at: ctx.clock.iso(),
          });
          fresh.stepStartedAt = null;
        });
        await input.record?.(null);
        return { ...ended, message: error.message };
      }
      if (error instanceof ConflictException && error.message === ERROR_CODES.SUBTASKS_RUNNING) {
        const wait = subtasksWait(ctx.clock.now());
        await runs.change(run.key, (fresh) => {
          writeRunState(fresh, { status: 'waiting', reason: wait, at: ctx.clock.iso() });
          fresh.stepStartedAt = null;
        });
        await input.record?.(null);
        return { ...ended, message: wait.message };
      }
      const detail = `automatic rebase failed: ${error instanceof Error ? error.message : 'unknown error'}`;
      await ctx.write(ARTIFACTS.error, `${detail}\n`);
      await runs.change(run.key, (fresh) => {
        writeRunState(fresh, {
          status: 'waiting',
          reason: {
            code: ERROR_CODES.REBASE_CONFLICT,
            message: reasonText(ERROR_CODES.REBASE_CONFLICT, detail),
          },
          at: ctx.clock.iso(),
        });
        fresh.stepStartedAt = null;
      });
      await input.record?.(null);
      return { exitCode: 1, message: detail };
    }
    if (input.record) {
      const fresh = await runs.findRun(run.key);
      await input.record(fresh?.currentStep ?? null);
    }
    return { ...ended, resume: next === 'resume' };
  };
}
