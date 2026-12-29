import 'reflect-metadata';
import { RunStop } from '../../agent/run/stop';
import { AppConfig } from '../../config/env/env';
import { RunRebaseService } from '../../api/run-commands/run-rebase.service';
import { REASON } from '../../contract/states/run-state';
import { storedState } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { RunMoves } from '../../steps/shared/base-moves/run-moves';
import { subtaskKey } from '../../core/errors/pipeline-result';
import {
  FAKE,
  LEAVE_MS,
  advance,
  STOP_WAIT_MS,
  sendStop,
  bootScene,
  claimDrive,
  commandOf,
  expectNoUnasked,
  leaveAfterHalt,
  markRunning,
  present,
  restartScene,
  seedEpic,
  seedRun,
  send,
  snapshot,
  task,
  until,
  type Scene,
} from './interrupt-commands.spec-helpers';

const KEY = 'PROJ-901';
const EPIC = 'PROJ-902';
const PART_A = subtaskKey(EPIC, 'a');
const PART_B = subtaskKey(EPIC, 'b');
const REPLAY = { step: 'prepare', prompt: 'Narrow the scope' };

/** Every scene a test boots, closed after it: a restart replaces the app of a scene, which then closes once. */
const scenes: Scene[] = [];

async function boot(): Promise<Scene> {
  const scene = await bootScene();
  scenes.push(scene);
  return scene;
}

/** A working run at `research`, whose start needs only its worktree, its drive claimed and the row stored as running. Fake time starts after it. */
async function workingRun(scene: Scene, key = KEY): Promise<void> {
  await seedRun(scene, key, 'research');
  await claimDrive(scene, key);
  await markRunning(scene, key);
  jest.useFakeTimers(FAKE);
}

function halted(scene: Scene, key: string): () => boolean {
  return () => scene.app.app.get(RunStop).halted(key);
}

function driveCount(scene: Scene, key: string): number {
  return scene.drives.filter((call) => call.key === key).length;
}

function stoppedBy(run: Awaited<ReturnType<RunRepository['findRun']>>): unknown {
  return run ? storedState(run).reason : null;
}

afterEach(async () => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  for (const scene of scenes.splice(0)) await scene.app.close();
});

describe('Replay of a working run', () => {
  it('waits for the step to leave, then replays once', async () => {
    const scene = await boot();
    await workingRun(scene);
    const before = await snapshot(scene, KEY);
    const replay = await send(scene, 'replay', KEY, REPLAY);
    await until(halted(scene, KEY));

    await advance(LEAVE_MS - 1_000);
    expect(scene.drivesOf('prepare')).toEqual([]);
    expect(await snapshot(scene, KEY)).toEqual(before);
    expect(scene.app.pipeline.leaving(KEY)).toMatchObject({ command: 'replay', step: 'research' });

    await advance(1_000);
    await until(() => scene.drivesOf('prepare').length === 1);
    expect(await replay.ended).toEqual({ ok: true, value: { key: KEY, status: 'started' } });
    expect(await snapshot(scene, KEY)).toMatchObject({ step: 'prepare', generation: before.generation! + 1 });
    await expectNoUnasked(scene);
  });

  it('a Stop that overtakes the wait ends the Replay stopped, and nothing starts or moves', async () => {
    const scene = await boot();
    await workingRun(scene);
    const before = await snapshot(scene, KEY);
    const replay = await send(scene, 'replay', KEY, REPLAY);
    await until(halted(scene, KEY));
    const stop = await sendStop(scene, KEY, 'ana');

    expect(await replay.ended).toEqual({ ok: true, value: { key: KEY, status: 'stopped' } });
    await advance(STOP_WAIT_MS);
    await stop.ended;
    await advance(LEAVE_MS);
    await until(() => !scene.app.pipeline.claimed(KEY));

    expect(scene.drivesOf('prepare')).toEqual([]);
    expect(await snapshot(scene, KEY)).toMatchObject({ ...before, state: 'stopped' });
    expect(stoppedBy(await scene.app.app.get(RunRepository).findRun(KEY))).toMatchObject({
      code: REASON.stopped,
      by: 'ana',
    });
    await expectNoUnasked(scene);
  });

  it('a restart while it waits runs the Replay again once, under the same command', async () => {
    const scene = await boot();
    await workingRun(scene);
    const before = await snapshot(scene, KEY);
    const replay = await send(scene, 'replay', KEY, REPLAY);
    await until(halted(scene, KEY));
    expect(await snapshot(scene, KEY)).toEqual(before);

    await restartScene(scene);
    await until(async () => (await commandOf(scene, replay.commandId))?.state === 'succeeded');

    expect(scene.drivesOf('prepare')).toHaveLength(1);
    expect(await snapshot(scene, KEY)).toMatchObject({ step: 'prepare', generation: before.generation! + 1 });
    await expectNoUnasked(scene);
  });

  it('while Docker is silent nothing changes, and the Replay goes on once Docker answers', async () => {
    const scene = await boot();
    await workingRun(scene);
    const before = await snapshot(scene, KEY);
    const reconcileMs = scene.app.app.get(AppConfig).env.RECONCILE_MS;
    scene.docker.silent = true;
    const replay = await send(scene, 'replay', KEY, REPLAY);
    await until(() => scene.app.pipeline.leaving(KEY) !== null);

    await advance(3 * reconcileMs);
    expect(scene.app.pipeline.leaving(KEY)).toMatchObject({
      command: 'replay',
      step: 'research',
      retryAt: expect.any(String),
    });
    expect(scene.drivesOf('prepare')).toEqual([]);
    expect(await snapshot(scene, KEY)).toEqual(before);

    scene.docker.silent = false;
    await advance(reconcileMs);
    await until(() => scene.drivesOf('prepare').length === 1);
    expect(await replay.ended).toEqual({ ok: true, value: { key: KEY, status: 'started' } });
    await expectNoUnasked(scene);
  });
});

describe('Remove of an epic with parts', () => {
  const family = [EPIC, PART_A, PART_B];
  const seedFamily = async (scene: Scene) => {
    await seedEpic(scene, EPIC, [
      [task('a', 'running'), 'implement'],
      [task('b', 'waiting'), 'requirements'],
    ]);
    await claimDrive(scene, EPIC);
    jest.useFakeTimers(FAKE);
  };
  const presence = (scene: Scene) => Promise.all(family.map((key) => present(scene, key)));

  it('removes the epic, its parts and their folders once the step has left', async () => {
    const scene = await boot();
    await seedFamily(scene);
    expect(await presence(scene)).toEqual([true, true, true]);
    const removal = await send(scene, 'remove', EPIC);
    await until(halted(scene, EPIC));

    await advance(LEAVE_MS - 1_000);
    expect(await presence(scene)).toEqual([true, true, true]);

    await advance(1_000);
    await until(async () => (await presence(scene)).every((here) => !here));
    expect(await removal.ended).toEqual({ ok: true, value: { key: EPIC } });
    await expectNoUnasked(scene);
  });

  it('a Stop sent to the epic refuses the Remove, and nothing is removed', async () => {
    const scene = await boot();
    await seedFamily(scene);
    const removal = await send(scene, 'remove', EPIC);
    await until(halted(scene, EPIC));
    const stop = await sendStop(scene, EPIC, 'ana');

    expect((await removal.ended).ok).toBe(false);
    await advance(STOP_WAIT_MS);
    await stop.ended;
    await advance(LEAVE_MS);
    await until(() => !scene.app.pipeline.claimed(EPIC));

    expect(await presence(scene)).toEqual([true, true, true]);
    expect(await snapshot(scene, EPIC)).toMatchObject({ state: 'stopped' });
    await expectNoUnasked(scene);
  });

  it('a restart runs the requeued Remove, which does the work', async () => {
    const scene = await boot();
    await seedFamily(scene);
    await send(scene, 'remove', EPIC);
    await until(halted(scene, EPIC));
    expect(await presence(scene)).toEqual([true, true, true]);

    await restartScene(scene);
    // The removal ends the command's row with the run: the end is that the family is gone.
    await until(async () => (await presence(scene)).every((here) => !here));

    expect(await presence(scene)).toEqual([false, false, false]);
    await expectNoUnasked(scene);
  });

  it('while Docker is silent nothing is removed, and the Remove goes on once Docker answers', async () => {
    const scene = await boot();
    await seedFamily(scene);
    const reconcileMs = scene.app.app.get(AppConfig).env.RECONCILE_MS;
    scene.docker.silent = true;
    const removal = await send(scene, 'remove', EPIC);
    await until(() => scene.app.pipeline.leaving(EPIC) !== null);

    await advance(3 * reconcileMs);
    expect(await presence(scene)).toEqual([true, true, true]);

    scene.docker.silent = false;
    await advance(reconcileMs);
    await until(async () => (await presence(scene)).every((here) => !here));
    expect((await removal.ended).ok).toBe(true);
    await expectNoUnasked(scene);
  });
});

describe('Skip of a working part', () => {
  const seedPart = async (scene: Scene) => {
    await seedEpic(scene, EPIC, [[task('a', 'running'), 'implement']]);
    await claimDrive(scene, PART_A);
    jest.useFakeTimers(FAKE);
  };

  it('records the part skipped only once its step has left', async () => {
    const scene = await boot();
    await seedPart(scene);
    const before = await snapshot(scene, EPIC);
    const skip = await send(scene, 'skip', EPIC, { taskId: 'a' });
    await until(halted(scene, PART_A));

    await advance(LEAVE_MS - 1_000);
    expect((await snapshot(scene, PART_A)).outcome).not.toBe('skipped');
    expect(await snapshot(scene, EPIC)).toEqual(before);

    await advance(1_000);
    await until(async () => (await snapshot(scene, PART_A)).outcome === 'skipped');
    expect((await skip.ended).ok).toBe(true);
    await expectNoUnasked(scene);
  });

  it('a Stop sent to the part refuses the Skip, and the part is not skipped', async () => {
    const scene = await boot();
    await seedPart(scene);
    const before = await snapshot(scene, EPIC);
    const skip = await send(scene, 'skip', EPIC, { taskId: 'a' });
    await until(halted(scene, PART_A));
    expect(await snapshot(scene, EPIC)).toEqual(before);
    const stop = await sendStop(scene, PART_A, 'ana');

    expect((await skip.ended).ok).toBe(false);
    await advance(STOP_WAIT_MS);
    await stop.ended;
    await advance(LEAVE_MS);
    await until(() => !scene.app.pipeline.claimed(PART_A));

    expect((await snapshot(scene, PART_A)).outcome).not.toBe('skipped');
    expect(await snapshot(scene, EPIC)).toMatchObject({
      step: before.step,
      generation: before.generation,
      prompt: before.prompt,
    });
    expect(driveCount(scene, EPIC)).toBe(0);
    await expectNoUnasked(scene);
  });

  it('a restart runs the requeued Skip, which records the part skipped', async () => {
    const scene = await boot();
    await seedPart(scene);
    const before = await snapshot(scene, EPIC);
    const skip = await send(scene, 'skip', EPIC, { taskId: 'a' });
    await until(halted(scene, PART_A));
    expect((await snapshot(scene, PART_A)).outcome).not.toBe('skipped');
    expect(await snapshot(scene, EPIC)).toEqual(before);

    await restartScene(scene);
    await until(async () => (await commandOf(scene, skip.commandId))?.state === 'succeeded');

    expect((await snapshot(scene, PART_A)).outcome).toBe('skipped');
    await expectNoUnasked(scene);
  });

  it('while Docker is silent the part is not skipped, and it is skipped once Docker answers', async () => {
    const scene = await boot();
    await seedPart(scene);
    const before = await snapshot(scene, EPIC);
    const reconcileMs = scene.app.app.get(AppConfig).env.RECONCILE_MS;
    scene.docker.silent = true;
    const skip = await send(scene, 'skip', EPIC, { taskId: 'a' });
    await until(() => scene.app.pipeline.leaving(PART_A) !== null);

    await advance(3 * reconcileMs);
    expect((await snapshot(scene, PART_A)).outcome).not.toBe('skipped');
    expect(await snapshot(scene, EPIC)).toEqual(before);

    scene.docker.silent = false;
    await advance(reconcileMs);
    await until(async () => (await snapshot(scene, PART_A)).outcome === 'skipped');
    expect((await skip.ended).ok).toBe(true);
    await expectNoUnasked(scene);
  });
});

describe("An epic's Replay", () => {
  const seedFamily = async (scene: Scene, parts: Parameters<typeof seedEpic>[2]) => {
    await seedEpic(scene, EPIC, parts);
    await claimDrive(scene, EPIC);
    jest.useFakeTimers(FAKE);
  };
  const replayFromResearch = { step: 'research', prompt: 'Split it again', by: 'person' };
  const twoParts: Parameters<typeof seedEpic>[2] = [
    [task('a', 'running'), 'implement'],
    [task('b', 'waiting'), 'requirements'],
  ];
  const presence = (scene: Scene) => Promise.all([present(scene, PART_A), present(scene, PART_B)]);

  it('removes the parts only after the step has left, then replays from research', async () => {
    const scene = await boot();
    await seedFamily(scene, twoParts);
    const before = await snapshot(scene, EPIC);
    const replay = await send(scene, 'replay', EPIC, replayFromResearch);
    await until(halted(scene, EPIC));

    await advance(LEAVE_MS - 1_000);
    expect(await presence(scene)).toEqual([true, true]);
    expect(await snapshot(scene, EPIC)).toEqual(before);

    await advance(1_000);
    await until(() => scene.drivesOf('research').length === 1);
    expect(await presence(scene)).toEqual([false, false]);
    expect(await replay.ended).toEqual({ ok: true, value: { key: EPIC, status: 'started' } });
    expect((await snapshot(scene, EPIC)).generation).toBe(before.generation! + 1);
    await expectNoUnasked(scene);
  });

  it('a Stop sent to the epic in between removes no part, and nothing starts', async () => {
    const scene = await boot();
    await seedFamily(scene, twoParts);
    const before = await snapshot(scene, EPIC);
    const replay = await send(scene, 'replay', EPIC, replayFromResearch);
    await until(halted(scene, EPIC));
    const stop = await sendStop(scene, EPIC, 'ana');

    expect(await replay.ended).toEqual({ ok: true, value: { key: EPIC, status: 'stopped' } });
    await advance(STOP_WAIT_MS);
    await stop.ended;
    await advance(LEAVE_MS);
    await until(() => !scene.app.pipeline.claimed(EPIC));

    expect(await presence(scene)).toEqual([true, true]);
    expect(await snapshot(scene, EPIC)).toMatchObject({
      step: before.step,
      generation: before.generation,
      prompt: before.prompt,
    });
    expect(scene.drivesOf('research')).toEqual([]);
    await expectNoUnasked(scene);
  });

  it('a restart runs the requeued Replay: the parts are removed and the generation rises once', async () => {
    const scene = await boot();
    await seedFamily(scene, twoParts);
    const before = await snapshot(scene, EPIC);
    const replay = await send(scene, 'replay', EPIC, replayFromResearch);
    await until(halted(scene, EPIC));
    expect(await presence(scene)).toEqual([true, true]);
    expect(await snapshot(scene, EPIC)).toEqual(before);
    expect(scene.drivesOf('research')).toEqual([]);

    await restartScene(scene);
    await until(async () => (await commandOf(scene, replay.commandId))?.state === 'succeeded');

    expect(await presence(scene)).toEqual([false, false]);
    expect((await snapshot(scene, EPIC)).generation).toBe(before.generation! + 1);
    await expectNoUnasked(scene);
  });

  it('while Docker is silent no part is removed, and they are removed once Docker answers', async () => {
    const scene = await boot();
    await seedFamily(scene, twoParts);
    const before = await snapshot(scene, EPIC);
    const reconcileMs = scene.app.app.get(AppConfig).env.RECONCILE_MS;
    scene.docker.silent = true;
    const replay = await send(scene, 'replay', EPIC, replayFromResearch);
    await until(() => scene.app.pipeline.leaving(EPIC) !== null);

    await advance(3 * reconcileMs);
    expect(await presence(scene)).toEqual([true, true]);
    expect(await snapshot(scene, EPIC)).toEqual(before);
    expect(scene.drivesOf('research')).toEqual([]);

    scene.docker.silent = false;
    await advance(reconcileMs);
    await until(() => scene.drivesOf('research').length === 1);
    expect(await presence(scene)).toEqual([false, false]);
    expect((await replay.ended).ok).toBe(true);
    await expectNoUnasked(scene);
  });

  it('a replay from plan-improve keeps the part that has started', async () => {
    const scene = await boot();
    await seedFamily(scene, [
      [task('a', 'running'), 'checks'],
      [task('b', 'waiting'), 'requirements'],
    ]);
    const replay = await send(scene, 'replay', EPIC, { ...replayFromResearch, step: 'plan-improve' });
    await until(halted(scene, EPIC));

    await advance(LEAVE_MS);
    await replay.ended;
    expect(await presence(scene)).toEqual([true, false]);
    await expectNoUnasked(scene);
  });
});

describe('Resume of a run that is leaving', () => {
  /** A Stop by `ana` stores the run stopped while its drive is still claimed; the Resume is then created after that Stop. */
  async function leavingRun(scene: Scene): Promise<void> {
    await workingRun(scene);
    const stop = await sendStop(scene, KEY, 'ana');
    await advance(STOP_WAIT_MS);
    await stop.ended;
    expect((await snapshot(scene, KEY)).state).toBe('stopped');
    expect(scene.app.pipeline.claimed(KEY)).toBe(true);
    scene.app.clock.advance(1_000);
  }
  const resumeByPerson = { by: 'person', level: null };

  it('starts the run once its drive has left, and no drive starts before', async () => {
    const scene = await boot();
    await leavingRun(scene);
    const resume = await send(scene, 'resume', KEY, resumeByPerson);
    await until(() => scene.app.pipeline.leaving(KEY) !== null);

    await advance(30_000);
    expect(driveCount(scene, KEY)).toBe(1);

    await advance(LEAVE_MS - 30_000);
    await until(() => driveCount(scene, KEY) === 2);
    expect((await resume.ended).ok).toBe(true);
    await expectNoUnasked(scene);
  });

  it('a second Stop refuses the Resume, and nothing starts', async () => {
    const scene = await boot();
    await leavingRun(scene);
    const resume = await send(scene, 'resume', KEY, resumeByPerson);
    await until(() => scene.app.pipeline.leaving(KEY) !== null);
    const stop = await sendStop(scene, KEY, 'ana');

    expect((await resume.ended).ok).toBe(false);
    await advance(STOP_WAIT_MS);
    await stop.ended;
    await advance(LEAVE_MS);
    await until(() => !scene.app.pipeline.claimed(KEY));

    expect(driveCount(scene, KEY)).toBe(1);
    expect((await snapshot(scene, KEY)).state).toBe('stopped');
    await expectNoUnasked(scene);
  });

  it('a restart runs the requeued Resume, which starts the run', async () => {
    const scene = await boot();
    await leavingRun(scene);
    const resume = await send(scene, 'resume', KEY, resumeByPerson);
    await until(() => scene.app.pipeline.leaving(KEY) !== null);
    expect(driveCount(scene, KEY)).toBe(1);

    await restartScene(scene);
    await until(async () => (await commandOf(scene, resume.commandId))?.state === 'succeeded');

    const startedHere = () => scene.drives.filter((call) => call.key === KEY && call.app === scene.generation);
    await until(() => startedHere().length === 1);
    expect(startedHere()).toHaveLength(1);
    await expectNoUnasked(scene);
  });

  it('while Docker is silent nothing starts, and the Resume starts once Docker answers', async () => {
    const scene = await boot();
    await leavingRun(scene);
    const reconcileMs = scene.app.app.get(AppConfig).env.RECONCILE_MS;
    scene.docker.silent = true;
    const resume = await send(scene, 'resume', KEY, resumeByPerson);
    await until(() => scene.app.pipeline.leaving(KEY) !== null);

    await advance(3 * reconcileMs);
    expect(driveCount(scene, KEY)).toBe(1);

    scene.docker.silent = false;
    await advance(reconcileMs);
    await until(() => driveCount(scene, KEY) === 2);
    expect((await resume.ended).ok).toBe(true);
    await expectNoUnasked(scene);
  });
});

describe('A queued Rebase behind a waiting Replay', () => {
  it('does not block the Replay, and the Rebase runs after the Replay has started', async () => {
    const scene = await boot();
    let openGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    // The drive of the run waits for its moves as RunDriver.takeRebase does, then leaves after the halt. It is set before the claim.
    scene.firstDrive = async (key) => {
      await gate;
      const signal = scene.app.app.get(RunStop).signal(key);
      await scene.app.app
        .get(RunMoves)
        .whenNoMove(key, signal)
        .catch(() => undefined);
      await leaveAfterHalt(signal);
    };
    await seedRun(scene, KEY, 'implement');
    await claimDrive(scene, KEY);
    jest.useFakeTimers(FAKE);
    // Whether the replayed drive had started when the Rebase ran.
    const rebasedAfterReplay: boolean[] = [];
    jest.spyOn(RunRebaseService.prototype, 'rebase').mockImplementation(async (key) => {
      rebasedAfterReplay.push(scene.drivesOf('prepare').length === 1);
      return { key, status: 'rebased' };
    });

    const replay = await send(scene, 'replay', KEY, REPLAY);
    const rebase = await send(scene, 'rebase', KEY, {});
    openGate();
    await until(halted(scene, KEY));

    await advance(LEAVE_MS);
    await until(() => scene.drivesOf('prepare').length === 1);
    expect(await replay.ended).toEqual({ ok: true, value: { key: KEY, status: 'started' } });
    expect((await rebase.ended).ok).toBe(true);
    expect(rebasedAfterReplay).toEqual([true]);
    await expectNoUnasked(scene);
  });
});
