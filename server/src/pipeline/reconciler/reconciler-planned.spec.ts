import 'reflect-metadata';
import { REASON } from '../../contract/reasons/reason-words';
import { isPlanned } from '../../contract/states/planned';
import { StepStatEntity } from '../../history/entities';
import { storedState, writeRunState } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { save } from '../../testing/runs.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { createTestApp } from '../../testing/test-app';
import type { TestApp } from '../../testing/test-app';
import { CommandService } from '../commands/command.service';
import { Reconciler } from './reconciler';

const KEY = 'PROJ-planned-1';

describe('a planned run (a backlog task that has not started)', () => {
  let app: TestApp;
  let accepted: unknown[][];

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    accepted = [];
    jest.spyOn(app.app.get(CommandService), 'accept').mockImplementation((...call) => {
      accepted.push(call);
      return Promise.resolve({} as never);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function plan(): Promise<void> {
    const runs = app.app.get(RunRepository);
    const run = await save(runs, KEY, 'requirements', 'waiting');
    writeRunState(run, {
      status: 'waiting',
      activeAttempt: null,
      reason: { code: REASON.notStarted, on: 'backlog', message: 'Waits for f95' },
    });
    await storeRun(runs, run);
    // The visit of an earlier life of the row: a pass that settles ended relaunches reads it.
    const now = app.clock.iso();
    await app.app.get(VisitRepository).saveStat(
      Object.assign(new StepStatEntity(), {
        runId: run.id,
        step: 'requirements',
        attempt: 1,
        attemptId: 'attempt-planned',
        startedAt: now,
        finishedAt: now,
        durationMs: 0,
        status: 'waiting',
        killReason: 'process died',
      }),
    );
  }

  it('is neither woken nor settled by the reconciler, and stays planned', async () => {
    await plan();
    app.clock.advance(24 * 60 * 60_000);

    await app.app.get(Reconciler).resumeWaits();
    await app.app.get(Reconciler).settleEndedRelaunches();
    await app.app.get(CommandService).idle();

    expect(accepted).toEqual([]);
    const run = (await app.app.get(RunRepository).findRun(KEY))!;
    const { state, reason } = storedState(run);
    expect(isPlanned(state, reason)).toBe(true);
    expect(run.currentStep).toBe('requirements');
  });
});
