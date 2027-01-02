import { ERROR_CODES } from '../contract/reasons/error-codes';
import { REASON, type StateReason } from '../contract/states/run-state';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import type { RunEntity, StepStatEntity } from '../history/entities';
import { repositoryVisit } from '../history/repository.spec-helpers';
import { storedState } from '../history/run-state';
import { StepStopped } from '../agent/run/step-stopped';
import { ChecksStopped } from '../environment/checks/check-pool';
import { ContainerDropped } from '../sandbox/containers/container-gate';
import { errorEnd, stoppedReason } from './step-error-end';
import { HELD_ACTION, PERSON_ACTION } from './contract/route';
import { closeStep, preparedMs } from './step-run';

describe('closeStep', () => {
  it('writes the visit and the run with one finalize call', async () => {
    const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'research' } as RunEntity;
    const visit = repositoryVisit();
    const finalized: unknown[][] = [];
    const finalize = (...args: unknown[]): Promise<null> => {
      finalized.push(args);
      return Promise.resolve(null);
    };
    const finishVisit = jest.fn();
    const change = jest.fn();
    const notify = jest.fn();
    const result = await closeStep({
      runs: { change, notify } as never,
      visits: { finalize, finishVisit } as never,
      flows: { activePhases: jest.fn().mockResolvedValue(['planning']) } as never,
      root: '/tmp',
      clock: new FakeClock(),
      run,
      stats: [],
      attemptId: 'attempt-1',
      previousStep: 'research',
      previousStatus: 'running',
      step: 'research',
      outcome: 'ok',
      visit,
      line: 'research done',
      exitCode: 0,
    });
    expect(finalized).toEqual([['attempt-1', run, visit]]);
    expect(finishVisit).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('K-1');
    expect(result).toEqual({ exitCode: 0, message: 'research done' });
  });

  it.each([
    ['StepStopped', new StepStopped()],
    ['ChecksStopped', new ChecksStopped()],
    ['ContainerDropped', new ContainerDropped()],
  ])('keeps who stopped the run when %s ends the step late', async (_name, error) => {
    const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'implement' } as RunEntity;
    const stored = { ...run, status: 'stopped', state: 'stopped', stateReason: JSON.stringify(stoppedReason('L')) };
    const end = errorEnd(error, '10:00', new FakeClock(), { RECONCILE_MS: 1000 });
    await closeStep({
      runs: { change: jest.fn(), notify: jest.fn(), findRun: jest.fn().mockResolvedValue(stored) } as never,
      visits: { finalize: jest.fn().mockResolvedValue(null) } as never,
      flows: { activePhases: jest.fn().mockResolvedValue(['implementation']) } as never,
      root: '/tmp',
      clock: new FakeClock(),
      run,
      stats: [],
      attemptId: 'attempt-1',
      previousStep: 'implement',
      previousStatus: 'running',
      step: 'implement',
      outcome: 'stopped',
      visit: repositoryVisit(),
      line: end?.line ?? '',
      exitCode: 1,
      code: end?.code,
      halt: { stop: { by: 'L' } },
    });
    expect(storedState(run)).toMatchObject({ state: 'stopped', reason: stoppedReason('L') });
  });

  /** Closes a stopped, waiting or failed end of run K-1 at its step and returns the run as it stores it. */
  async function closeLate(input: {
    outcome: 'stopped' | 'waiting' | 'failed';
    code?: string;
    halt?: { stop: { by?: string } | null };
    row?: RunEntity;
    previousStep?: string;
    previousStatus?: string;
    previousReason?: StateReason;
  }): Promise<RunEntity> {
    const step = 'implement';
    const run = { id: 1, key: 'K-1', status: 'running', currentStep: step } as RunEntity;
    await closeStep({
      runs: { change: jest.fn(), notify: jest.fn(), findRun: jest.fn().mockResolvedValue(input.row ?? null) } as never,
      visits: { finalize: jest.fn().mockResolvedValue(null) } as never,
      flows: { activePhases: jest.fn().mockResolvedValue(['implementation', 'checks', 'pipeline']) } as never,
      root: '/tmp',
      clock: new FakeClock(),
      run,
      stats: [],
      attemptId: 'attempt-1',
      previousStep: input.previousStep ?? step,
      previousStatus: input.previousStatus ?? 'running',
      previousReason: input.previousReason,
      halt: input.halt,
      step,
      outcome: input.outcome,
      visit: repositoryVisit(),
      line: 'the end',
      exitCode: 1,
      code: input.code,
    });
    return run;
  }

  /** A row that stores `reason` for a run that is working. */
  const storedAs = (reason: StateReason): RunEntity =>
    ({ state: 'working', stateReason: JSON.stringify(reason) }) as RunEntity;

  const STOPPED_BY_L = stoppedReason('L');
  const CODES = [...new Set<string>([...Object.values(REASON), ...Object.values(ERROR_CODES)])];

  it.each([
    ['StepStopped', new StepStopped()],
    ['ChecksStopped', new ChecksStopped()],
    ['ContainerDropped', new ContainerDropped()],
  ])('waits with no reason when %s ends the step late and no Stop asked for its halt', async (_name, error) => {
    const end = errorEnd(error, '10:00', new FakeClock(), { RECONCILE_MS: 1000 });
    for (const halt of [undefined, { stop: null }]) {
      const run = await closeLate({ outcome: 'stopped', code: end?.code, halt });
      expect(storedState(run).state).toBe('waiting');
      expect(storedState(run).reason).toBeFalsy();
      expect(run.currentStep).toBe('implement');
    }
  });

  it.each(CODES)('a stopped end with no Stop and no stored reason waits, whatever its code %s', async (code) => {
    const run = await closeLate({ outcome: 'stopped', code });
    expect(storedState(run).state).toBe('waiting');
    expect(storedState(run).reason).toBeFalsy();
  });

  it.each(CODES)(
    'a stopped end with no Stop stays stopped only when the stored reason is STOPPED: %s',
    async (code) => {
      const run = await closeLate({ outcome: 'stopped', code, row: storedAs({ code, message: 'stored' }) });
      expect(storedState(run).state).toBe(code === REASON.stopped ? 'stopped' : 'waiting');
    },
  );

  it.each(CODES)('a Stop stores stopped with who asked, whatever the code %s', async (code) => {
    const run = await closeLate({ outcome: 'stopped', code, halt: { stop: { by: 'ann' } } });
    expect(storedState(run)).toMatchObject({ state: 'stopped', reason: stoppedReason('ann') });
  });

  it.each(CODES.filter((code) => code !== REASON.stopped))(
    'an end of %s that waits or fails never stores stopped, even over a stored Stop',
    async (code) => {
      for (const outcome of ['waiting', 'failed'] as const) {
        const run = await closeLate({ outcome, code, row: storedAs(STOPPED_BY_L) });
        expect(storedState(run).state).not.toBe('stopped');
      }
    },
  );

  it('ends waiting for a resumed run whose step stopped again with no Stop: a previous STOPPED is not kept', async () => {
    const run = await closeLate({ outcome: 'stopped', code: REASON.stopped, previousReason: STOPPED_BY_L });
    expect(storedState(run).state).toBe('waiting');
    expect(storedState(run).reason).toBeFalsy();
  });

  it('keeps a stop from a later step that settle kept, with who stopped it', async () => {
    const run = await closeLate({
      outcome: 'stopped',
      code: REASON.stopped,
      previousStep: 'pipeline',
      previousStatus: 'stopped',
      previousReason: STOPPED_BY_L,
    });
    expect(run.currentStep).toBe('pipeline');
    expect(storedState(run)).toMatchObject({ state: 'stopped', reason: STOPPED_BY_L });
  });

  const checkReason = {
    code: ERROR_CODES.CHECK_FAILED,
    message:
      'checks step failed: checks failed: app: npm run test:browser --prefix dashboard failed again on unchanged files after a relaunch',
  };

  it.each([
    [
      'keeps the failed check as the reason when implement ends ok over a run failed at checks',
      'ok' as const,
      'checks' as const,
      '2026-12-10T10:00:00.000Z implement done\n- resolved the rebase\n',
      checkReason,
      'checks',
    ],
    [
      'writes the step own failure when its visit fails',
      'failed' as const,
      undefined,
      '2026-12-10T10:00:00.000Z implement failed: boom',
      { code: ERROR_CODES.STEP_FAILED, message: 'implement step failed: implement failed: boom' },
      'checks',
    ],
  ])('%s', async (_name, outcome, moveTo, line, reason, currentStep) => {
    const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'implement' } as RunEntity;
    await closeStep({
      runs: { change: jest.fn(), notify: jest.fn() } as never,
      visits: { finalize: jest.fn().mockResolvedValue(null) } as never,
      flows: { activePhases: jest.fn().mockResolvedValue(['implementation', 'checks']) } as never,
      root: '/tmp',
      clock: new FakeClock(),
      run,
      stats: [],
      attemptId: 'attempt-1',
      previousStep: 'checks',
      previousStatus: 'failed',
      previousReason: checkReason,
      step: 'implement',
      outcome,
      moveTo,
      visit: repositoryVisit(),
      line,
      exitCode: outcome === 'ok' ? 0 : 1,
    });
    expect(storedState(run)).toMatchObject({ state: 'failed', reason });
    expect(run.currentStep).toBe(currentStep);
  });
});

describe('the reason a waiting end stores', () => {
  const close = async (code: string, line: string) => {
    const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'pipeline' } as RunEntity;
    await closeStep({
      runs: { change: jest.fn(), notify: jest.fn() } as never,
      visits: { finalize: jest.fn().mockResolvedValue(null) } as never,
      flows: { activePhases: jest.fn().mockResolvedValue(['implementation', 'checks', 'pipeline']) } as never,
      root: '/tmp',
      clock: new FakeClock(),
      run,
      stats: [],
      attemptId: 'attempt-1',
      previousStep: 'pipeline',
      previousStatus: 'running',
      step: 'pipeline',
      outcome: 'waiting',
      code,
      visit: repositoryVisit(),
      line,
      exitCode: 0,
    });
    return storedState(run).reason;
  };

  it.each([
    [ERROR_CODES.CI_NOT_RUN, HELD_ACTION],
    [ERROR_CODES.PIPELINE_UNFIXED, PERSON_ACTION],
  ])('gives %s its sentence of who acts', async (code, action) => {
    expect(await close(code, 'it waits')).toMatchObject({ code, message: `it waits. ${action}` });
  });

  it('stores a reason that already holds the sentence unchanged', async () => {
    const line = `it waits. ${HELD_ACTION}`;
    expect(await close(ERROR_CODES.CI_NOT_RUN, line)).toMatchObject({ code: ERROR_CODES.CI_NOT_RUN, message: line });
  });

  it('keeps the line of any other code', async () => {
    expect(await close(ERROR_CODES.HOST_UNAVAILABLE, 'the host is down')).toMatchObject({
      code: ERROR_CODES.HOST_UNAVAILABLE,
      message: 'the host is down',
    });
  });
});

describe('the reason a done end stores', () => {
  const topRun = (extra: Partial<RunEntity> = {}): RunEntity =>
    ({ id: 1, key: 'K-1', status: 'running', currentStep: 'merge-request', parentRunId: null, ...extra }) as RunEntity;

  /** Ends the merge-request step as done with `phases` active, and returns what the run stores. */
  async function doneEnd(run: RunEntity, phases: string[], extra: Partial<Parameters<typeof closeStep>[0]> = {}) {
    await closeStep({
      runs: { change: jest.fn(), notify: jest.fn() } as never,
      visits: { finalize: jest.fn().mockResolvedValue(null) } as never,
      flows: { activePhases: jest.fn().mockResolvedValue(phases) } as never,
      root: '/tmp',
      clock: new FakeClock(),
      run,
      stats: [],
      attemptId: 'attempt-1',
      previousStep: 'merge-request',
      previousStatus: 'running',
      step: 'merge-request',
      outcome: 'ok',
      moveTo: 'done',
      visit: repositoryVisit(),
      line: 'merge-request done',
      exitCode: 0,
      ...extra,
    });
    return storedState(run);
  }

  it('marks a top-level run with no merge request unwatched, so it is done and not active', async () => {
    const state = await doneEnd(topRun(), ['planning', 'implementation', 'checks', 'ci'], { noMergeRequest: true });
    expect(state).toMatchObject({ state: 'waiting', reason: { code: 'READY_TO_MERGE', on: 'merge', unwatched: true } });
  });

  it('marks a top-level run whose flow has no CI phase unwatched', async () => {
    const state = await doneEnd(topRun(), ['planning', 'implementation', 'checks', 'code-review']);
    expect(state).toMatchObject({ state: 'waiting', reason: { code: 'READY_TO_MERGE', unwatched: true } });
  });

  it('leaves a top-level run with a merge request on the watched merge', async () => {
    const state = await doneEnd(topRun(), ['planning', 'implementation', 'checks', 'code-review', 'ci']);
    expect(state.state).toBe('waiting');
    expect(state.reason?.unwatched).toBeUndefined();
  });

  it('leaves a subtask without the flag, whatever its flow', async () => {
    const state = await doneEnd(topRun({ parentRunId: 7 }), ['planning', 'implementation'], { noMergeRequest: true });
    expect(state.state).toBe('waiting');
    expect(state.reason?.unwatched).toBeUndefined();
  });

  it('keeps the stored flag when a later close of the done run stores its end again', async () => {
    const stored = {
      code: 'READY_TO_MERGE',
      message: 'Ready to merge',
      on: 'merge' as const,
      unwatched: true as const,
    };
    const state = await doneEnd(topRun({ status: 'done' }), ['planning', 'ci'], {
      previousStatus: 'done',
      previousReason: stored,
    });
    expect(state.reason).toMatchObject({ code: 'READY_TO_MERGE', unwatched: true });
  });
});

describe('the visit stats a step holds', () => {
  const stat = (id: number, finishedAt: string) => ({ id, finishedAt }) as StepStatEntity;

  it('gives the wait since the visit before it, and none for the first visit of a run', () => {
    const stats = [stat(1, '2026-01-01T00:00:00.000Z'), stat(2, '2026-01-01T00:01:00.000Z')];
    expect(preparedMs(stats, '2026-01-01T00:01:30.000Z')).toBe(30_000);
    expect(preparedMs(stats, '2026-01-01T00:00:10.000Z')).toBe(0);
    expect(preparedMs([], '2026-01-01T00:01:30.000Z')).toBeNull();
  });

  it('adds the visit it closed once, so a later reader of the held stats finds it', async () => {
    const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'research' } as RunEntity;
    const closed = stat(7, '2026-01-01T00:02:00.000Z');
    const stats = [stat(6, '2026-01-01T00:01:00.000Z')];
    const close = () =>
      closeStep({
        runs: { change: jest.fn(), notify: jest.fn() } as never,
        visits: { finalize: jest.fn().mockResolvedValue(closed) } as never,
        flows: { activePhases: jest.fn().mockResolvedValue(['planning']) } as never,
        root: '/tmp',
        clock: new FakeClock(),
        run,
        stats,
        attemptId: 'attempt-1',
        previousStep: 'research',
        previousStatus: 'running',
        step: 'research',
        outcome: 'ok',
        visit: repositoryVisit(),
        line: 'research done',
        exitCode: 0,
      });

    await close();
    await close();

    expect(stats.map((item) => item.id)).toEqual([6, 7]);
  });
});

describe('the reason a failed end stores', () => {
  const whole = 'pipeline step failed: pipeline already failed for this commit\nproject: g/d\njob: unit\nstack line';

  const fail = async (documents?: { kind: string; fileName: string; body: string }[]) => {
    const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'pipeline' } as RunEntity;
    const visit = { ...repositoryVisit(), ...(documents ? { documents } : {}) };
    await closeStep({
      runs: { change: jest.fn(), notify: jest.fn() } as never,
      visits: { finalize: jest.fn().mockResolvedValue(null) } as never,
      flows: { activePhases: jest.fn().mockResolvedValue(['implementation', 'checks', 'pipeline']) } as never,
      root: '/tmp',
      clock: new FakeClock(),
      run,
      stats: [],
      attemptId: 'attempt-1',
      previousStep: 'pipeline',
      previousStatus: 'running',
      step: 'pipeline',
      outcome: 'failed',
      visit,
      line: `2026-12-10T10:00:00.000Z ${whole.replace('pipeline step failed: ', '')}`,
      exitCode: 1,
    });
    return { reason: storedState(run).reason, documents: visit.documents ?? [] };
  };

  it('stores the first line only and keeps the whole in the error document', async () => {
    const end = await fail();
    expect(end.reason?.message).toBe('pipeline step failed: pipeline already failed for this commit');
    expect(end.documents.find((document) => document.kind === 'error')?.body).toContain('stack line');
  });

  it('keeps the whole beside an error document the step wrote itself', async () => {
    const end = await fail([{ kind: 'error', fileName: '', body: 'own error\n' }]);
    const body = end.documents.find((document) => document.kind === 'error')?.body ?? '';
    expect(body).toContain('own error');
    expect(body).toContain('stack line');
  });
});
