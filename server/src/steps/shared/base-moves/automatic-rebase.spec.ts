import { ConflictException } from '@nestjs/common';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { storedState } from '../../../history/run-state';
import type { RunEntity } from '../../../history/entities';
import type { RunRepository } from '../../../history/runs/run.repository';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { HELD_ACTION } from '../../contract/route';
import type { StepContext } from '../../step-core';
import type { RunRebase } from '../../run-rebase';
import { automaticRebase } from './automatic-rebase';

/**
 * Runs the work after the visit closed. The Rebase throws `failure`, or resolves when it is none; `halted` is Stop;
 * `record` is the row writer. Returns the run, what the work ended in and what was written.
 */
async function afterClose(
  failure: Error | null,
  options: { halted?: boolean; haltedDuringMove?: boolean; record?: (to: string | null) => Promise<void> } = {},
  run = { key: 'PROJ-1', status: 'running', currentStep: 'pipeline', stepStartedAt: 'x' } as unknown as RunEntity,
) {
  let halted = options.halted ?? false;
  const runs = {
    change: async (_key: string, change: (fresh: RunEntity) => void) => change(run),
    findRun: () => Promise.resolve(run),
  } as unknown as RunRepository;
  const written: string[] = [];
  const ctx = {
    opened: { run },
    clock: new FakeClock(),
    write: async (_artifact: unknown, text: string) => void written.push(text),
  } as unknown as StepContext;
  const rebase = {
    rebase: () => {
      if (options.haltedDuringMove) halted = true;
      if (failure) return Promise.reject(failure);
      run.currentStep = 'implement';
      return Promise.resolve('resolve');
    },
  } as unknown as Pick<RunRebase, 'rebase'>;
  const ended = await automaticRebase({
    ctx,
    runs,
    rebase,
    halted: () => halted,
    record: options.record,
  })({
    exitCode: 0,
    message: '',
  });
  return { run, ended, written };
}

describe('automatic rebase', () => {
  it('blocks as a rebase conflict for any other failure', async () => {
    const { run, ended } = await afterClose(new ConflictException('merge failed'));

    const { state, reason } = storedState(run);
    expect(state).toBe('waiting');
    expect(reason?.code).toBe(ERROR_CODES.REBASE_CONFLICT);
    expect(reason?.on).toBe('planner');
    expect(reason?.message).toContain(HELD_ACTION);
    expect(reason?.message).not.toContain('Resume');
    expect(ended.exitCode).toBe(1);
  });

  it('calls record with the step the run went to once the move ends', async () => {
    const recorded: (string | null)[] = [];

    await afterClose(null, { record: (to) => Promise.resolve(void recorded.push(to)) });

    expect(recorded).toEqual(['implement']);
  });

  it('calls record with no step when Stop cancels the move', async () => {
    const recorded: (string | null)[] = [];

    const { ended } = await afterClose(null, { halted: true, record: (to) => Promise.resolve(void recorded.push(to)) });

    expect(recorded).toEqual([null]);
    expect(ended.message).toBe('automatic rebase cancelled by Stop');
  });

  it('returns the cancelled message for a move that throws after the run is halted, and writes neither the run nor an error', async () => {
    const recorded: (string | null)[] = [];

    const { run, ended, written } = await afterClose(new Error('move cut by the halt'), {
      haltedDuringMove: true,
      record: (to) => Promise.resolve(void recorded.push(to)),
    });

    expect(ended.message).toBe('automatic rebase cancelled by Stop');
    expect(recorded).toEqual([null]);
    expect(written).toEqual([]);
    expect(run.stepStartedAt).toBe('x');
    expect(storedState(run).reason).toBeNull();
  });

  it('does not take a failed row write for a failed move', async () => {
    const failure = new Error('row not written');
    const run = {
      key: 'PROJ-1',
      status: 'running',
      currentStep: 'pipeline',
      stepStartedAt: 'x',
    } as unknown as RunEntity;

    await expect(afterClose(null, { record: () => Promise.reject(failure) }, run)).rejects.toBe(failure);

    expect(storedState(run).reason?.code).not.toBe(ERROR_CODES.REBASE_CONFLICT);
  });
});
