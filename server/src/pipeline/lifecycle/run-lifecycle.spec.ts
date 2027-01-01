import 'reflect-metadata';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { REASON, type StateReason } from '../../contract/states/run-state';
import type { StepName } from '../../contract/steps/steps';
import { isPlannedRun } from '../../history/backlog/task-rows';
import { storedState, writeRunState } from '../../history/run-state';
import { SubtaskPort } from '../subtasks/port';
import { RunRepository } from '../../history/runs/run.repository';
import { storeQueuedBacklogRun, storeQueuedPart } from '../../testing/queued-runs.spec-helpers';
import { createTestApp, type TestApp } from '../../testing/test-app';
import { PipelineService } from '../pipeline.service';
import { PlaceKeeper } from '../places/place-keeper';
import { RunDriver } from './driving/run-driver';

const TASK = 'PROJ-11';
const PART = 'PROJ-12-a';

describe('RunLifecycle.startDetached of a queued backlog start', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp();
    await storeQueuedBacklogRun(app, TASK);
    await storeQueuedPart(app, PART);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  const runs = () => app.app.get(RunRepository);

  /** Whether the backlog's pass was woken, as the scheduler registers its wake with the keeper. */
  function watchWake(): { woken: () => boolean } {
    let woken = false;
    app.app.get(PlaceKeeper).onBacklogWake(() => {
      woken = true;
    });
    return { woken: () => woken };
  }

  /** The run is planned again and its place is gone: only the part holds one, in the rows and in the keeper. */
  async function expectHandedBack(): Promise<void> {
    const task = (await runs().findRun(TASK))!;
    expect(isPlannedRun(task)).toBe(true);
    expect(storedState((await runs().findRun(PART))!).reason?.code).toBe(REASON.queued);
    expect((await runs().heldPlaces()).length).toBe(1);
    expect(app.app.get(PlaceKeeper).held()).toBe(1);
  }

  it('gives the place back when its drive fails before its first claim, and leaves the retry to the next tick', async () => {
    const wake = watchWake();
    jest.spyOn(RunDriver.prototype, 'drive').mockRejectedValueOnce(new Error('the drive died'));

    await app.app.get(PipelineService).startDetached(TASK);
    await app.settled();

    await expectHandedBack();
    expect(wake.woken()).toBe(false);
  });

  it('gives the place of a part back when its drive fails before its first claim, in the wait it had', async () => {
    const wake = watchWake();
    jest.spyOn(RunDriver.prototype, 'drive').mockRejectedValueOnce(new Error('the drive died'));

    await app.app.get(PipelineService).startDetached(PART);
    await app.settled();

    expect(storedState((await runs().findRun(PART))!)).toMatchObject({ state: 'waiting', reason: null });
    expect(storedState((await runs().findRun(TASK))!).reason?.code).toBe(REASON.queued);
    expect((await runs().heldPlaces()).length).toBe(1);
    expect(app.app.get(PlaceKeeper).held()).toBe(1);
    expect(wake.woken()).toBe(false);
  });

  it('wakes the epic of a part whose drive ends without a claim, so its next pass sends the part again', async () => {
    const epic = `${PART}-epic`;
    await runs().change(epic, (row) => {
      writeRunState(row, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: ERROR_CODES.SUBTASK_WAITING, message: 'subtasks' },
      });
    });
    await runs().change(PART, (row) => {
      row.prompt = 'Do the part';
    });
    const woken: string[] = [];
    jest.spyOn(SubtaskPort.prototype, 'resumeParent').mockImplementation((parent) => {
      woken.push(parent.key);
      return Promise.resolve();
    });
    jest.spyOn(RunDriver.prototype, 'drive').mockResolvedValueOnce({ exitCode: 0, message: 'nothing to do' });

    await app.app.get(PipelineService).startDetached(PART);
    await app.settled();

    expect(woken).toEqual([epic]);
  });

  it('gives the place back when its drive ends without a claim, and wakes the backlog pass at once', async () => {
    const wake = watchWake();
    jest.spyOn(RunDriver.prototype, 'drive').mockResolvedValueOnce({ exitCode: 0, message: 'nothing to do' });

    await app.app.get(PipelineService).startDetached(TASK);
    await app.settled();

    await expectHandedBack();
    expect(wake.woken()).toBe(true);
  });

  it('gives the place back when its drive ends in a failed result, and leaves the retry to the next tick', async () => {
    const wake = watchWake();
    jest.spyOn(RunDriver.prototype, 'drive').mockResolvedValueOnce({ exitCode: 1, message: 'the step failed' });

    await app.app.get(PipelineService).startDetached(TASK);
    await app.settled();

    await expectHandedBack();
    expect(wake.woken()).toBe(false);
  });

  it('gives the place back when the start returns without a drive', async () => {
    const result = await app.app.get(PipelineService).startDetached(TASK, {}, 'nowhere' as StepName);
    await app.settled();

    expect(result).toEqual({ kind: 'refused', message: 'nowhere is unknown' });
    await expectHandedBack();
  });

  it('leaves the run to the drive that owns it when a second start is refused as busy', async () => {
    let leave!: () => void;
    const held = new Promise<{ exitCode: number; message: string }>((done) => {
      leave = () => done({ exitCode: 0, message: 'done' });
    });
    jest.spyOn(RunDriver.prototype, 'drive').mockReturnValueOnce(held);
    const pipeline = app.app.get(PipelineService);

    try {
      await pipeline.startDetached(TASK);
      const second = await pipeline.startDetached(TASK);

      expect(second).toMatchObject({ kind: 'refused', code: ERROR_CODES.RUN_BUSY });
      expect(storedState((await runs().findRun(TASK))!).reason?.code).toBe(REASON.queued);
    } finally {
      leave();
    }
    await app.settled();
    expect(isPlannedRun((await runs().findRun(TASK))!)).toBe(true);
  });

  /**
   * A run the lifecycle drives, stored `status` with `reason` at implement while its drive holds it, keeps its place until
   * the drive leaves.
   */
  async function heldWhileDriven(
    status: 'waiting' | 'failed',
    reason: StateReason | null,
    result: { exitCode: number; message: string },
  ): Promise<void> {
    let leave!: () => void;
    const left = new Promise<{ exitCode: number; message: string }>((done) => {
      leave = () => done(result);
    });
    let stored!: () => void;
    const written = new Promise<void>((done) => {
      stored = done;
    });
    jest.spyOn(RunDriver.prototype, 'drive').mockImplementationOnce(async () => {
      await runs().change(TASK, (row) => {
        writeRunState(row, { status, currentStep: 'implement', reason });
      });
      stored();
      return left;
    });
    const keeper = app.app.get(PlaceKeeper);

    await app.app.get(PipelineService).startDetached(TASK);
    try {
      await written;
      await keeper.handOut(new Set([TASK]));
      // The queued part holds one place, and the run its drive holds holds the other.
      expect(keeper.held()).toBe(2);
    } finally {
      leave();
    }
    await app.settled();
    await keeper.handOut(new Set([TASK]));
    expect(keeper.held()).toBe(1);
  }

  it('keeps the place of a run between its steps while its drive holds it, and frees it when the drive leaves', () =>
    heldWhileDriven('waiting', null, { exitCode: 0, message: 'done' }));

  it('keeps the place of a run stored failed while its drive tries again, and frees it when the drive leaves', () =>
    heldWhileDriven('failed', null, { exitCode: 1, message: 'the step failed' }));

  it('keeps the place of a run returned to implement while its drive holds it, and frees it when the drive leaves', () =>
    heldWhileDriven(
      'waiting',
      { code: REASON.returned, message: 'The parser drops a row.' },
      { exitCode: 0, message: 'done' },
    ));
});
