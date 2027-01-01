import { RunStop } from '../../../agent/run/stop';
import { ServerClosing } from '../../../core/errors/server-closing';
import { STOP_CLEANUP } from '../../commands/halting/stopped-cleanup';
import { RunDrives } from './drives';
import { RunHolds } from './holds';
import { RunningInterrupt } from './running';
import { StopInterrupt } from './stop-run';

const KEY = 'KEY-1';

interface ReleaseRecord {
  status: string;
  code?: string;
  by?: string;
}

/**
 * The plain classes with fakes. Docker answers `docker.answer` on every stop; a step that stops closes into a wait, as it
 * does for real, and the time of the waits is jest's fake time.
 */
function world(options: { claimed?: boolean; docker?: 'gone' | 'unknown'; gate?: Promise<void> } = {}) {
  const runStop = new RunStop();
  const holds = new RunHolds();
  const releases: ReleaseRecord[] = [];
  const documents: string[] = [];
  const run = {
    key: KEY,
    id: 1,
    status: 'running',
    currentStep: 'implement',
    activeAttempt: 'a1' as string | null,
    stepStartedAt: null,
  };
  /** What `leaving` reads at each notify: the dashboard reads the wait from it when it hears the change. */
  const notices: Array<ReturnType<RunningInterrupt['leaving']>> = [];
  const runs = {
    // Each read is a copy, as a read of the database is: a copy taken before the step closed keeps its attempt.
    findRun: async () => ({ ...run }),
    hold: async () => undefined,
    letGo: async () => undefined,
    notify: () => notices.push(running.leaving(KEY)),
    // As the database does: a release writes only against the attempt the stored run still holds; otherwise it adopts
    // the stored row and writes nothing.
    release: async (copy: typeof run, change: { status: string; reason?: { code: string; by?: string } }) => {
      if (copy.activeAttempt !== run.activeAttempt) return Object.assign(copy, run);
      releases.push({ status: change.status, code: change.reason?.code, by: change.reason?.by });
      run.status = change.status;
      run.activeAttempt = null;
      return Object.assign(copy, run);
    },
  };
  const drives = new RunDrives(runs as never, runStop);
  if (options.claimed) drives.claim(KEY);
  const docker = { answer: options.docker ?? 'gone' };
  const seenHalts: unknown[] = [];
  const sandbox = {
    stopRun: async (key: string) => {
      seenHalts.push(runStop.haltOf(key));
      if (options.gate) await options.gate;
      // The step closes into a wait during the kill, and closing the step clears its attempt.
      if (docker.answer === 'gone') {
        run.status = 'waiting';
        run.activeAttempt = null;
      }
      return docker.answer;
    },
  };
  const clock = { now: () => 0, iso: () => '2026-12-28T00:00:00.000Z' };
  const running = new RunningInterrupt(
    runs as never,
    {
      putDocument: async (_run: unknown, kind: string) => {
        documents.push(kind);
      },
    } as never,
    { finalize: async () => undefined } as never,
    clock,
    sandbox as never,
    { env: { STOP_GRACE_S: 10, RECONCILE_MS: 5_000 } } as never,
    runStop,
    drives,
    holds,
  );
  const stopping = new StopInterrupt(
    runs as never,
    { latestVisits: async () => new Map() } as never,
    runStop,
    drives,
    running,
    () => null,
  );
  return { stopping, running, runStop, drives, holds, seenHalts, releases, docker, documents, run, notices };
}

/** Lets every promise that is ready run, under fake timers too. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Advances fake time in steps, so each wait that starts on the way is armed. */
async function advance(ms: number): Promise<void> {
  for (let waited = 0; waited < ms; waited += 200) {
    await jest.advanceTimersByTimeAsync(200);
  }
}

describe('RunDrives and RunHolds', () => {
  it("a drive's left resolves only after release, and release leaves the run not halted", async () => {
    const { drives, runStop } = world();
    drives.claim(KEY);
    runStop.halt(KEY);
    let left = false;
    void drives.left(KEY).then(() => {
      left = true;
    });
    await flush();
    expect(left).toBe(false);
    await drives.release(KEY);
    await flush();
    expect(left).toBe(true);
    expect(runStop.halted(KEY)).toBe(false);
  });

  it('a hold is released once, and a second release is harmless', async () => {
    const holds = new RunHolds();
    const hold = holds.take(KEY);
    let released = false;
    void holds.released(KEY).then(() => {
      released = true;
    });
    await flush();
    expect(released).toBe(false);
    hold.release();
    hold.release();
    await flush();
    expect(released).toBe(true);
    expect(holds.held(KEY)).toBe(false);
  });

  it('stop makes the current hold stopped', () => {
    const holds = new RunHolds();
    const hold = holds.take(KEY);
    expect(hold.stopped()).toBe(false);
    holds.stop(KEY);
    expect(hold.stopped()).toBe(true);
  });
});

describe('StopInterrupt', () => {
  it('a Stop with a name is recorded on the halt while the step is interrupted', async () => {
    const { stopping, seenHalts, releases } = world();
    const result = await stopping.stop(KEY, 'ana');
    expect(seenHalts[0]).toEqual({ stop: { by: 'ana' } });
    expect(result).toEqual({ kind: 'stopped' });
    expect(releases).toEqual([{ status: 'stopped', code: expect.any(String), by: 'ana' }]);
  });

  it('a Stop whose drive is still claimed leaves the run halted', async () => {
    const { stopping, runStop } = world({ claimed: true });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const stopped = stopping.stop(KEY, 'ana');
      await advance(20_000);
      expect(await stopped).toEqual({ kind: 'stopped' });
    } finally {
      jest.useRealTimers();
    }
    expect(runStop.halted(KEY)).toBe(true);
  });

  it('a run whose drive leaves after the Stop returned is no longer halted', async () => {
    const { stopping, drives, runStop } = world({ claimed: true });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const stopped = stopping.stop(KEY, 'ana');
      await advance(20_000);
      await stopped;
    } finally {
      jest.useRealTimers();
    }
    expect(runStop.halted(KEY)).toBe(true);
    await drives.release(KEY);
    expect(runStop.halted(KEY)).toBe(false);
  });

  it('a Stop resolves a waiting interrupt as stopped', async () => {
    const { stopping, running, drives } = world({ claimed: true });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const waiting = running.interrupt(KEY, { command: 'replay' });
      await flush();
      const stopped = stopping.stop(KEY, 'ana');
      expect(await waiting).toEqual({ kind: 'stopped' });
      await drives.release(KEY);
      await advance(20_000);
      await stopped;
    } finally {
      jest.useRealTimers();
    }
  });

  it('an interrupt asked while a Stop still waits on the drive resolves left only after the Stop has made its last write', async () => {
    const { stopping, running, drives, releases } = world({ claimed: true });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const stopped = stopping.stop(KEY, 'ana');
      await flush();
      const interrupting = running.interrupt(KEY, { command: 'replay' });
      let answered = false;
      void interrupting.then(() => {
        answered = true;
      });
      await advance(5_000);
      expect(answered).toBe(false);
      await drives.release(KEY);
      const interrupted = await interrupting;
      expect(releases).toEqual([{ status: 'stopped', code: expect.any(String), by: 'ana' }]);
      expect(interrupted.kind).toBe('left');
      if (interrupted.kind === 'left') interrupted.hold.release();
      expect(await stopped).toEqual({ kind: 'stopped' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('a Stop during a hold stores stopped with the name and makes the hold stopped', async () => {
    const { stopping, running, releases } = world();
    const interrupted = await running.interrupt(KEY, { command: 'replay' });
    if (interrupted.kind !== 'left') throw new Error('the interrupt should take the run');
    expect(await stopping.stop(KEY, 'ana')).toEqual({ kind: 'stopped' });
    expect(interrupted.hold.stopped()).toBe(true);
    expect(releases).toEqual([{ status: 'stopped', code: expect.any(String), by: 'ana' }]);
    interrupted.hold.release();
  });

  it('a Stop that overtakes an interrupt waiting on a silent Docker writes the cleanup when the row is waiting', async () => {
    const { stopping, running, documents, run } = world({ docker: 'unknown' });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const waiting = running.interrupt(KEY, { command: 'replay' });
      await advance(1_000);
      run.status = 'waiting';
      expect(await stopping.stop(KEY, 'ana')).toEqual({ kind: 'stopped' });
      expect(await waiting).toEqual({ kind: 'stopped' });
    } finally {
      jest.useRealTimers();
    }
    expect(documents).toEqual([STOP_CLEANUP]);
  });

  it('a Stop that overtakes an interrupt waiting on a silent Docker writes the cleanup when the row is running', async () => {
    const { stopping, running, documents } = world({ docker: 'unknown' });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const waiting = running.interrupt(KEY, { command: 'replay' });
      await advance(1_000);
      expect(await stopping.stop(KEY, 'ana')).toEqual({ kind: 'stopped' });
      expect(await waiting).toEqual({ kind: 'stopped' });
    } finally {
      jest.useRealTimers();
    }
    expect(documents).toEqual([STOP_CLEANUP]);
  });

  it('a Stop that overtakes an interrupt keeps a run its step ended as done, and answers done', async () => {
    const { stopping, running, releases, run } = world({ docker: 'unknown' });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const waiting = running.interrupt(KEY, { command: 'replay' });
      await advance(1_000);
      run.status = 'done';
      expect(await stopping.stop(KEY, 'ana')).toEqual({ kind: 'done' });
      expect(await waiting).toEqual({ kind: 'stopped' });
    } finally {
      jest.useRealTimers();
    }
    expect(releases).toEqual([]);
  });
});

describe('RunningInterrupt', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('an interrupt is still pending after 60 s and resolves left when the drive is released', async () => {
    const { running, drives } = world({ claimed: true });
    const pending = running.interrupt(KEY, { command: 'replay' });
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await advance(60_000);
    expect(settled).toBe(false);
    await drives.release(KEY);
    const result = await pending;
    expect(result.kind).toBe('left');
  });

  it('with Docker unknown it stays pending, shows the next try, and resolves once Docker answers', async () => {
    const { running, docker } = world({ docker: 'unknown' });
    const pending = running.interrupt(KEY, { command: 'remove' });
    await advance(60_000);
    expect(running.leaving(KEY)).toMatchObject({ command: 'remove', step: 'implement' });
    expect(running.leaving(KEY)?.retryAt).toEqual(expect.any(String));
    docker.answer = 'gone';
    await advance(5_000);
    expect((await pending).kind).toBe('left');
    expect(running.leaving(KEY)).toBeNull();
  });

  it('tells the dashboard when the wait starts, when Docker is tried again, and when it ends', async () => {
    const { running, docker, notices } = world({ docker: 'unknown' });
    const pending = running.interrupt(KEY, { command: 'remove' });
    await advance(10_000);
    docker.answer = 'gone';
    await advance(5_000);
    expect((await pending).kind).toBe('left');
    expect(notices[0]).toEqual({ command: 'remove', step: 'implement' });
    expect(notices.some((notice) => notice?.retryAt !== undefined)).toBe(true);
    expect(notices[notices.length - 1]).toBeNull();
  });

  it('a Stop that lands while the Docker call of a waiting interrupt is still open ends its wait at once', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { stopping, running, docker, notices } = world({ docker: 'unknown', gate });
    const waiting = running.interrupt(KEY, { command: 'replay' });
    await flush();
    expect(running.leaving(KEY)).toMatchObject({ command: 'replay', step: 'implement' });
    const before = notices.length;
    expect(await stopping.stop(KEY, 'ana')).toEqual({ kind: 'stopped' });
    expect(running.leaving(KEY)).toBeNull();
    expect(notices.slice(before)).toContainEqual(null);
    docker.answer = 'gone';
    open();
    expect(await waiting).toEqual({ kind: 'stopped' });
  });

  it('tells the dashboard when a Stop ends the wait', async () => {
    const { stopping, running, drives, notices } = world({ claimed: true });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const waiting = running.interrupt(KEY, { command: 'replay' });
      await flush();
      const stopped = stopping.stop(KEY, 'ana');
      expect(await waiting).toEqual({ kind: 'stopped' });
      expect(notices[notices.length - 1]).toBeNull();
      await drives.release(KEY);
      await advance(20_000);
      await stopped;
    } finally {
      jest.useRealTimers();
    }
  });

  it('records no Stop and stores nothing', async () => {
    const { running, seenHalts, releases } = world();
    const interrupted = await running.interrupt(KEY, { command: 'skip' });
    expect(seenHalts[0]).toEqual({ stop: null });
    expect(releases).toEqual([]);
    if (interrupted.kind === 'left') interrupted.hold.release();
  });

  it('a second interrupt of a held key waits for the release', async () => {
    const { running } = world();
    const first = await running.interrupt(KEY, { command: 'replay' });
    if (first.kind !== 'left') throw new Error('the first interrupt should take the run');
    let settled = false;
    const second = running.interrupt(KEY, { command: 'resume' });
    void second.then(() => {
      settled = true;
    });
    await advance(10_000);
    expect(settled).toBe(false);
    first.hold.release();
    expect((await second).kind).toBe('left');
  });

  it('close ends a waiting interrupt with ServerClosing and refuses every later one', async () => {
    const { running, drives } = world({ claimed: true });
    const waiting = running.interrupt(KEY, { command: 'replay' });
    running.close();
    await expect(waiting).rejects.toBeInstanceOf(ServerClosing);
    await expect(running.interrupt(KEY, { command: 'replay' })).rejects.toBeInstanceOf(ServerClosing);
    await drives.release(KEY);
  });
});
