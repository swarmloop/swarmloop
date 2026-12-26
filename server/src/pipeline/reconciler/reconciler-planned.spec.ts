import 'reflect-metadata';
import { REASON } from '../../contract/reasons/reason-words';
import { isPlanned } from '../../contract/states/planned';
import { CommandRepository } from '../../history/commands/command.repository';
import { StepStatEntity } from '../../history/entities';
import { storedState, writeRunState } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { storeQueuedBacklogRun, storeQueuedPart } from '../../testing/queued-runs.spec-helpers';
import { save } from '../../testing/runs.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { createTestApp } from '../../testing/test-app';
import type { TestApp } from '../../testing/test-app';
import { CommandService } from '../commands/command.service';
import { PlaceKeeper } from '../places/place-keeper';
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
    await app.settled();

    expect(accepted).toEqual([]);
    const run = (await app.app.get(RunRepository).findRun(KEY))!;
    const { state, reason } = storedState(run);
    expect(isPlanned(state, reason)).toBe(true);
    expect(run.currentStep).toBe('requirements');
  });
});

describe('a backlog start queued when the server restarts', () => {
  const TASK = 'PROJ-11';
  const PART = 'PROJ-12-a';
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp();
    await storeQueuedBacklogRun(app, TASK);
    await storeQueuedPart(app, PART);
  });

  afterEach(async () => {
    await app.close();
  });

  /** The start command of the task, accepted as the backlog submits it, then taken and ended as `state` says. */
  async function startCommand(state: 'executing' | 'succeeded'): Promise<string> {
    const commands = app.app.get(CommandRepository);
    const { command } = await commands.accept({
      type: 'start',
      key: TASK,
      payload: {},
      create: { targetPath: null, startedBy: 'test-admin' },
      admit: () => undefined,
    });
    await commands.start(command.id);
    if (state === 'succeeded') await commands.finish(command.id, 'succeeded', null);
    return command.id;
  }

  /** The server restarts, and the new process reconciles; the task and its place are read in it. */
  async function afterRestart(): Promise<TestApp> {
    expect(await app.app.get(RunRepository).heldPlaces()).toBe(2);
    app = await app.restart();
    await app.settled();
    return app;
  }

  async function expectHandedBack(restarted: TestApp): Promise<void> {
    const runs = restarted.app.get(RunRepository);
    const task = (await runs.findRun(TASK))!;
    expect(isPlanned(storedState(task).state, storedState(task).reason)).toBe(true);
    expect(storedState((await runs.findRun(PART))!).reason?.code).toBe(REASON.queued);
    expect(await runs.heldPlaces()).toBe(1);
    expect(restarted.app.get(PlaceKeeper).held()).toBe(1);
  }

  it('goes back to its planned wait when its start command was executing, and the command fails', async () => {
    const id = await startCommand('executing');

    const restarted = await afterRestart();

    await expectHandedBack(restarted);
    const command = await restarted.app.get(CommandRepository).find(id);
    expect(command?.state).toBe('failed');
    expect(command?.result).toContain('server restarted');
  });

  it('goes back to its planned wait when its start succeeded before its drive died', async () => {
    await startCommand('succeeded');

    await expectHandedBack(await afterRestart());
  });
});
