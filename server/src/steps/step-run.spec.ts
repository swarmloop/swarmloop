import { ERROR_CODES } from '../contract/reasons/error-codes';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import type { RunEntity, StepStatEntity } from '../history/entities';
import { repositoryVisit } from '../history/repository.spec-helpers';
import { storedState } from '../history/run-state';
import { stoppedReason } from '../pipeline/commands/halting/stop-close';
import { StepStopped } from '../agent/run/step-stopped';
import { ChecksStopped } from '../environment/checks/check-pool';
import { ContainerDropped } from '../sandbox/containers/container-gate';
import { errorEnd } from './step-error-end';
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
    });
    expect(storedState(run)).toMatchObject({ state: 'stopped', reason: stoppedReason('L') });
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
