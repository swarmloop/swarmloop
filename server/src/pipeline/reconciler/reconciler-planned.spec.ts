import 'reflect-metadata';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { SERVER_INSTANCE } from '../../core/runtime/server-instance';
import { SubtaskPort } from '../subtasks/port';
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

describe('a backlog start or a part start queued when the server restarts', () => {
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
  async function startCommand(state: 'executing' | 'succeeded', key: string = TASK): Promise<string> {
    const commands = app.app.get(CommandRepository);
    const { command } = await commands.accept({
      type: 'start',
      key,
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
    expect((await app.app.get(RunRepository).heldPlaces()).length).toBe(2);
    app = await app.restart();
    await app.settled();
    return app;
  }

  async function expectHandedBack(restarted: TestApp): Promise<void> {
    const runs = restarted.app.get(RunRepository);
    const task = (await runs.findRun(TASK))!;
    expect(isPlanned(storedState(task).state, storedState(task).reason)).toBe(true);
    expect(storedState((await runs.findRun(PART))!)).toMatchObject({ state: 'waiting', reason: null });
    expect((await runs.heldPlaces()).length).toBe(0);
    expect(restarted.app.get(PlaceKeeper).held()).toBe(0);
  }

  it('goes back to its planned wait when its start command was executing, and the command fails', async () => {
    const id = await startCommand('executing');

    const restarted = await afterRestart();

    await expectHandedBack(restarted);
    const command = await restarted.app.get(CommandRepository).find(id);
    expect(command?.state).toBe('failed');
    expect(command?.result).toContain('server restarted');
  });

  it('wakes the epic of a part whose executing start the restart lost, once, after the part went back', async () => {
    const epic = `${PART}-epic`;
    await app.app.get(RunRepository).change(epic, (row) => {
      writeRunState(row, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: ERROR_CODES.SUBTASK_WAITING, message: 'subtasks' },
      });
    });
    await startCommand('executing', PART);
    const woken: string[] = [];
    jest.spyOn(SubtaskPort.prototype, 'resumeParent').mockImplementation((parent, key) => {
      woken.push(`${parent.key} ${key}`);
      return Promise.resolve();
    });

    const restarted = await afterRestart();

    expect(woken).toEqual([`${epic} place-start-${epic}-${SERVER_INSTANCE}`]);
    expect(storedState((await restarted.app.get(RunRepository).findRun(PART))!)).toMatchObject({
      state: 'waiting',
      reason: null,
    });
    expect((await restarted.app.get(RunRepository).heldPlaces()).length).toBe(0);
    expect(restarted.app.get(PlaceKeeper).held()).toBe(0);
  });

  it('goes back to its planned wait when its start succeeded before its drive died', async () => {
    await startCommand('succeeded');

    await expectHandedBack(await afterRestart());
  });
});
