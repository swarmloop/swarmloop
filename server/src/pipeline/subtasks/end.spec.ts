import type { Logger } from '@nestjs/common';
import type { RunEntity } from '../../history/entities';
import { storedState, writeRunState } from '../../history/run-state';
import { runInHaltScope } from '../../core/runtime/halt-scope';
import type { Interrupted } from '../lifecycle/interrupt/running';
import { SubtaskEnd, type SkipControls } from './end';

/** A part's run, waiting on its epic, as a row the fakes write to. */
function waitingPart(): RunEntity {
  const run = { id: 7, key: 'epic-part', status: 'running', currentStep: 'implement' } as RunEntity;
  writeRunState(run, { status: 'waiting', reason: { code: 'SUBTASK_WAITING', message: 'waits' } });
  return run;
}

/** The runs fake: a change applies to the row it is given, as the real one does, and the row is kept. */
function rowsOf(row: RunEntity) {
  return {
    change: jest.fn(async (_key: string, apply: (run: RunEntity) => void) => {
      apply(row);
      return row;
    }),
  };
}

const noDocuments = { latestDocuments: async () => [], putDocument: async () => undefined } as never;
const noChat = {
  pendingQuestions: async () => [],
  pendingEscalations: async () => [],
  markTaken: async () => undefined,
} as never;

function hold(stopped: boolean) {
  return { stopped: () => stopped, release: jest.fn() };
}

/** Skip controls whose interrupt answers `interrupt` and whose supersede writes nothing. */
function controlsAnswering(interrupt: () => Promise<Interrupted>): SkipControls {
  return { interrupt, supersede: async () => undefined };
}

function closing(controls: SkipControls) {
  const row = waitingPart();
  const runs = rowsOf(row);
  const warn = jest.fn();
  const logger = { warn } as unknown as Logger;
  const port = { skipping: () => controls, closeMergeRequests: jest.fn() };
  const end = new SubtaskEnd(runs as never, noDocuments, noChat, port, logger);
  return { row, runs, warn, port, end };
}

describe('SubtaskEnd', () => {
  it('leaves a part that a Stop overtook not skipped, and closes no merge request', async () => {
    const { row, warn, port, end } = closing(controlsAnswering(async () => ({ kind: 'stopped' })));

    await end.close({} as RunEntity, row, 'skipped by its epic');

    expect(storedState(row)).toMatchObject({ state: 'waiting' });
    expect(port.closeMergeRequests).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the next pass tries again'));
  });

  it('leaves a part not skipped when a Stop reached it while the skip waited, and releases the hold', async () => {
    const taken = hold(true);
    const { row, port, end } = closing(controlsAnswering(async () => ({ kind: 'left', hold: taken })));

    await end.close({} as RunEntity, row, 'skipped by its epic');

    expect(storedState(row)).toMatchObject({ state: 'waiting' });
    expect(taken.release).toHaveBeenCalled();
    expect(port.closeMergeRequests).not.toHaveBeenCalled();
  });

  it('starts no interrupt for a step that is already halted, and rethrows the halt', async () => {
    const interrupt = jest.fn(async (): Promise<Interrupted> => ({ kind: 'stopped' }));
    const { row, end } = closing(controlsAnswering(interrupt));
    const halt = new AbortController();
    halt.abort(new Error('the epic step was halted'));

    await expect(runInHaltScope(halt.signal, () => end.close({} as RunEntity, row, 'x'))).rejects.toThrow(
      'the epic step was halted',
    );
    expect(interrupt).not.toHaveBeenCalled();
  });

  it('ends its wait when the epic step is halted before the drive leaves, and releases the hold that arrives later', async () => {
    let arrive: (value: Interrupted) => void = () => undefined;
    const arrived = new Promise<Interrupted>((resolve) => (arrive = resolve));
    const { row, runs, end } = closing(controlsAnswering(() => arrived));
    const halt = new AbortController();

    const closed = runInHaltScope(halt.signal, () => end.close({} as RunEntity, row, 'skipped by its epic'));
    halt.abort(new Error('the epic step was halted'));

    await expect(closed).rejects.toThrow('the epic step was halted');
    expect(runs.change).not.toHaveBeenCalled();
    const late = hold(false);
    arrive({ kind: 'left', hold: late });
    await arrived;
    expect(late.release).toHaveBeenCalled();
  });
});
