import { memoryAgentSteps } from '../../testing/memory-agent-steps';
import 'reflect-metadata';
import type { AppConfig } from '../../config/env/env';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import type { RunEntity } from '../../history/entities';
import { RunStop } from '../../agent/run/stop';
import type { RunStateChange } from '../../history/run-state';
import { storedState, writeRunState } from '../../history/run-state';
import { REASON } from '../../contract/states/run-state';
import { waitOf } from '../../contract/states/waits';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { waitsForMain } from '../backlog/main/readings';
import type { RunOutcome } from '../../core/errors/run-outcome';
import type { VisitDraft } from '../../history/visits/visit';
import { SandboxService } from '../../sandbox/sandbox.service';
import { AgentLauncher } from '../../steps/shared/agent-start/agent-launcher';
import { StepStopped } from '../../agent/run/step-stopped';
import { RunDriver } from './driving/run-driver';
import { RunLifecycle } from './run-lifecycle';

interface FakeContainer {
  id: string;
  name: string;
  run?: string;
}

/** A docker that lists containers by label and by name, as the real one does, and records every call. */
function fakeDocker(containers: FakeContainer[], options: { silent?: boolean; stubborn?: boolean } = {}) {
  const calls: string[][] = [];
  const docker = async (args: string[]): Promise<string> => {
    calls.push(args);
    if (options.silent) throw new Error('Cannot connect to the Docker daemon');
    if (args[0] === 'ps') {
      const filter = args[args.indexOf('--filter') + 1];
      const [kind, ...rest] = filter.split('=');
      const value = rest.join('=');
      if (kind === 'label') {
        return containers
          .filter((item) => item.run === value.replace('swarmloop.run=', ''))
          .map((item) => item.id)
          .join('\n');
      }
      return containers
        .filter((item) => item.name.includes(value))
        .map((item) => item.name)
        .join('\n');
    }
    const target = args[args.length - 1];
    const index = containers.findIndex((item) => item.id === target || item.name === target);
    if (index === -1) throw new Error(`Error response from daemon: No such container: ${target}`);
    if (args[0] === 'kill' || !options.stubborn) containers.splice(index, 1);
    return '';
  };
  return { docker, calls };
}

function sandboxWith(docker: ReturnType<typeof fakeDocker>['docker']): SandboxService {
  const sandbox = new SandboxService();
  sandbox.useDocker(docker);
  return sandbox;
}

describe('SandboxService.stopRun', () => {
  it('stops gracefully, then kills, then lists by label again', async () => {
    const containers = [{ id: 'c1', name: 'swarmloop-key-1-implement', run: 'KEY-1' }];
    const fake = fakeDocker(containers, { stubborn: true });

    const result = await sandboxWith(fake.docker).stopRun('KEY-1', 'implement', 7);

    expect(result).toBe('gone');
    const verbs = fake.calls.map((args) => args[0]);
    expect(fake.calls).toContainEqual(['stop', '-t', '7', 'c1']);
    expect(verbs.indexOf('stop')).toBeLessThan(verbs.indexOf('kill'));
    expect(verbs.lastIndexOf('ps')).toBeGreaterThan(verbs.indexOf('kill'));
    expect(fake.calls[0]).toEqual(['ps', '-q', '--filter', 'label=swarmloop.run=KEY-1']);
  });

  it('does not touch a container of another run with a similar name', async () => {
    const containers = [
      { id: 'c1', name: 'swarmloop-key-1-implement', run: 'KEY-1' },
      { id: 'c10', name: 'swarmloop-key-10-implement', run: 'KEY-10' },
    ];
    const fake = fakeDocker(containers);

    await sandboxWith(fake.docker).stopRun('KEY-1', 'implement', 10);

    expect(containers.map((item) => item.id)).toEqual(['c10']);
    expect(fake.calls.flat()).not.toContain('c10');
    expect(fake.calls.flat()).not.toContain('swarmloop-key-10-implement');
  });

  it('finds a container that was started before the labels by its name', async () => {
    const containers = [{ id: 'old', name: 'swarmloop-key-1-code-review-security' }];
    const fake = fakeDocker(containers);

    expect(await sandboxWith(fake.docker).stopRun('KEY-1', 'code-review', 10)).toBe('gone');
    expect(containers).toEqual([]);
  });

  it('is unknown when docker does not answer', async () => {
    expect(await sandboxWith(fakeDocker([], { silent: true }).docker).stopRun('KEY-1', 'implement', 10)).toBe(
      'unknown',
    );
  });
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function lifecycleWith(run: Partial<RunEntity>, stopRun: jest.Mock, onRelease: () => void = () => undefined) {
  const state = { ...run } as RunEntity;
  const released: { status: string; code?: string }[] = [];
  const finalized: { attemptId: string | null; status: string; killReason: string | null; code?: string }[] = [];
  const written: { kind: string; body: string }[] = [];
  const runs = {
    // Each read is a copy, as a read of the database is: a copy taken before the step closed keeps its attempt.
    findRun: jest.fn(async () => ({ ...state })),
    held: async () => false,
    hold: async () => undefined,
    letGo: async () => undefined,
    change: jest.fn(async (_key: string, apply: (run: RunEntity) => void) => {
      apply(state);
      return state;
    }),
    notify: jest.fn(),
    recordPassFailure: jest.fn(async () => undefined),
    // As the database does: a release writes only against the attempt the stored run still holds; otherwise it adopts
    // the stored row and writes nothing.
    release: jest.fn(async (run: RunEntity, change: RunStateChange) => {
      onRelease();
      if (run.activeAttempt !== state.activeAttempt) return Object.assign(run, { ...state });
      writeRunState(state, { status: change.status, reason: change.reason });
      state.activeAttempt = null;
      released.push({ status: change.status, code: change.reason?.code });
      return Object.assign(run, { ...state });
    }),
  };
  const visits = {
    latestVisits: async () => new Map(),
    finalize: jest.fn(async (attemptId: string | null, closed: RunEntity, visit: VisitDraft) => {
      finalized.push({
        attemptId,
        status: visit.status,
        killReason: visit.killReason,
        code: storedState(closed).reason?.code,
      });
      return null;
    }),
  };
  const documents = {
    latestBody: async () => null,
    putDocument: jest.fn(async (_run: RunEntity, kind: string, body: string) => {
      written.push({ kind, body });
    }),
  };
  const clock = new FakeClock();
  const runStop = new RunStop();
  const driverGate = deferred<{ exitCode: number; message: string }>();
  const driven: string[] = [];
  const driver = {
    missingInput: async () => null,
    drive: (step: string) => {
      driven.push(step);
      return driverGate.promise;
    },
  };
  const lifecycle = new RunLifecycle(
    runs as never,
    documents as never,
    { get: () => undefined } as never,
    { env: { STOP_GRACE_S: 10 } } as unknown as AppConfig,
    visits as never,
    runStop,
    clock,
    { stopRun } as never,
    {} as never,
    driver as never,
    {} as never,
    {} as never,
    { limits: async () => null } as never,
    { noting: <T>(_key: string, change: () => Promise<T>) => change() } as never,
    { backlogWake: () => undefined } as never,
  );
  /** The run is in flight: a started step whose driver waits until `leave`. */
  const claim = () => lifecycle.startDetached(state.key);
  /** The driver ends and startDetached lets the run go. */
  const leave = async () => {
    driverGate.resolve({ exitCode: 0, message: 'done' });
    await new Promise<void>((done) => setImmediate(done));
  };
  return { lifecycle, runStop, state, released, finalized, written, driven, clock, claim, leave };
}

const RUNNING = { key: 'KEY-1', status: 'running', currentStep: 'implement', activeAttempt: 'a1' } as const;

describe('RunLifecycle.stop', () => {
  it('writes stopped only when no labeled container of the run is listed', async () => {
    const listed = ['c1'];
    const listedAtRelease: number[] = [];
    const stopRun = jest.fn(async () => {
      listed.length = 0;
      return 'gone';
    });
    const world = lifecycleWith(RUNNING, stopRun, () => listedAtRelease.push(listed.length));

    const result = await world.lifecycle.stop('KEY-1');

    expect(result).toEqual({ kind: 'stopped' });
    expect(world.released).toEqual([{ status: 'stopped', code: 'STOPPED' }]);
    expect(listedAtRelease).toEqual([0]);
    expect(stopRun).toHaveBeenCalledWith('KEY-1', 'implement', 10);
    expect(world.runStop.halted('KEY-1')).toBe(false);
  });

  it('is blocked with RESOURCE_UNKNOWN, never stopped, when docker does not answer', async () => {
    const world = lifecycleWith(RUNNING, jest.fn().mockResolvedValue('unknown'));

    const result = await world.lifecycle.stop('KEY-1');

    expect(result).toEqual({ kind: 'stopped' });
    expect(world.finalized).toEqual([{ attemptId: 'a1', status: 'killed', killReason: 'stop', code: 'STOPPED' }]);
    expect(world.written).toEqual([{ kind: 'stop_cleanup', body: 'implement' }]);
    expect(world.released).toEqual([]);
    expect(world.runStop.halted('KEY-1')).toBe(true);
  });

  it('does not release a run that a container is still listed for', async () => {
    const world = lifecycleWith(RUNNING, jest.fn().mockResolvedValueOnce('gone').mockResolvedValueOnce('unknown'));

    const result = await world.lifecycle.stop('KEY-1');

    expect(result).toEqual({ kind: 'stopped' });
    expect(world.finalized.map((item) => item.code)).toEqual(['STOPPED']);
    expect(world.written).toEqual([{ kind: 'stop_cleanup', body: 'implement' }]);
  });

  it('stores STOPPED with no cleanup document when the driver does not leave in time and docker answers', async () => {
    const world = lifecycleWith(RUNNING, jest.fn().mockResolvedValue('gone'));
    await world.claim();
    let result: RunOutcome;
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const stopping = world.lifecycle.stop('KEY-1');
      for (let waited = 0; waited <= 20_000; waited += 200) {
        await jest.advanceTimersByTimeAsync(200);
        world.clock.advance(200);
      }
      result = await stopping;
    } finally {
      jest.useRealTimers();
    }

    expect(result).toEqual({ kind: 'stopped' });
    expect(world.finalized).toEqual([{ attemptId: 'a1', status: 'killed', killReason: 'stop', code: 'STOPPED' }]);
    expect(world.written).toEqual([]);
    await world.leave();
  });

  it('keeps the outcome of a step that finalized while the Stop waited for it', async () => {
    const gate = deferred();
    const stopRun = jest.fn(async () => {
      await gate.promise;
      return 'gone';
    });
    const world = lifecycleWith(RUNNING, stopRun);
    await world.claim();

    const stopping = world.lifecycle.stop('KEY-1');
    await Promise.resolve();
    // The step closes as done and the driver leaves, then the kill returns.
    world.state.status = 'done';
    world.state.activeAttempt = null;
    await world.leave();
    gate.resolve();
    await stopping;

    expect(world.released).toEqual([]);
    expect(world.runStop.halted('KEY-1')).toBe(false);
  });

  it('turns a step that the kill made fail into stopped', async () => {
    const gate = deferred();
    const world = lifecycleWith(
      RUNNING,
      jest.fn(async () => (await gate.promise, 'gone')),
    );
    await world.claim();

    const stopping = world.lifecycle.stop('KEY-1');
    await Promise.resolve();
    world.state.status = 'failed';
    world.state.activeAttempt = null;
    await world.leave();
    gate.resolve();
    await stopping;

    expect(world.released).toEqual([{ status: 'stopped', code: 'STOPPED' }]);
  });

  it('leaves a run that is not running and has no intent alone', async () => {
    const stopRun = jest.fn();
    const world = lifecycleWith({ ...RUNNING, status: 'done' }, stopRun);

    expect(await world.lifecycle.stop('KEY-1')).toEqual({ kind: 'done' });
    expect(stopRun).not.toHaveBeenCalled();
    expect(world.released).toEqual([]);
  });

  it('turns a step that closed into a wait while the Stop waited for it into stopped', async () => {
    const gate = deferred();
    const world = lifecycleWith(
      RUNNING,
      jest.fn(async () => (await gate.promise, 'gone')),
    );
    await world.claim();

    const stopping = world.lifecycle.stop('KEY-1');
    await Promise.resolve();
    world.state.status = 'waiting';
    world.state.activeAttempt = null;
    await world.leave();
    gate.resolve();
    await stopping;

    expect(world.released).toEqual([{ status: 'stopped', code: 'STOPPED' }]);
  });

  it('leaves a run that no start has taken yet alone', async () => {
    const stopRun = jest.fn();
    const world = lifecycleWith({ key: 'KEY-1', status: 'waiting', currentStep: 'requirements' }, stopRun);

    expect(await world.lifecycle.stop('KEY-1', 'ana')).toEqual({ kind: 'stopped' });
    expect(world.released).toEqual([]);
  });

  describe('a run in a wait', () => {
    const waits = [
      ['CI', 'pipeline', REASON.ciTimeout],
      ['main', 'implement', REASON.waitsForMain],
      ['another task', 'implement', ERROR_CODES.SUBTASKS_RUNNING],
      ['a planner', 'implement', REASON.asksPlanner],
      ['no reason', 'implement', undefined],
    ] as const;

    function waitingRun(step: string, code: string | undefined, stopRun = jest.fn()) {
      const world = lifecycleWith({ key: 'KEY-1', currentStep: step }, stopRun);
      writeRunState(world.state, {
        status: 'waiting',
        reason: code ? { code, message: 'waits' } : null,
      });
      return world;
    }

    it.each(waits)(
      'is stored stopped when it waits on %s, and the end of the wait starts nothing',
      async (_name, step, code) => {
        const stopRun = jest.fn();
        const world = waitingRun(step, code, stopRun);

        expect(await world.lifecycle.stop('KEY-1', 'ana')).toEqual({ kind: 'stopped' });

        expect(stopRun).not.toHaveBeenCalled();
        const stored = storedState(world.state);
        expect(stored.state).toBe('stopped');
        expect(stored.reason?.by).toBe('ana');
        expect(world.state.currentStep).toBe(step);
        expect(waitOf(stored.reason?.code)).toBeNull();
        expect(waitsForMain(world.state)).toBe(false);
      },
    );

    it("continues its step on a person's Resume", async () => {
      const world = waitingRun('pipeline', REASON.ciTimeout);

      await world.lifecycle.stop('KEY-1', 'ana');
      expect(storedState(world.state).state).toBe('stopped');
      await world.lifecycle.startDetached('KEY-1', { startBy: 'person' });

      expect(world.driven).toEqual(['pipeline']);
      await world.leave();
    });
  });

  it('finishes a Stop whose intent survived a restart, even though the run is no longer running', async () => {
    const world = lifecycleWith({ ...RUNNING, status: 'failed' }, jest.fn().mockResolvedValue('gone'));
    world.runStop.halt('KEY-1');

    await world.lifecycle.stop('KEY-1');

    expect(world.released).toEqual([{ status: 'stopped', code: 'STOPPED' }]);
  });
});

describe('RunDriver with a Stop', () => {
  function driverWith(runStop: RunStop, execute: () => Promise<{ exitCode: number; message: string }>) {
    return new RunDriver(
      { findRun: async () => null } as never,
      {} as never,
      { get: () => ({ execute }) } as never,
      { env: { MAX_LAUNCHES: 3, MAX_RETURNS: 3, MAX_RUN_USD: 50 } } as unknown as AppConfig,
      {} as never,
      runStop,
      new FakeClock(),
      { flush: async () => undefined } as never,
      { workspaceStop: async () => null } as never,
      { admit: async () => ({ kind: 'admitted', start: { agent: false } }) } as never,
      { takeRefusal: () => null } as never,
    );
  }

  it('starts no hop once the intent is stored', async () => {
    const runStop = new RunStop();
    runStop.halt('KEY-1');
    const executed: string[] = [];
    const execute = async () => {
      executed.push('implement');
      return { exitCode: 0, message: 'done' };
    };

    await driverWith(runStop, execute).drive('implement', 'KEY-1', {});

    expect(executed).toEqual([]);
  });

  it.each(['implement', 'code-review', 'pipeline'] as const)(
    'starts no next step when a Stop arrives during %s',
    async (step) => {
      const runStop = new RunStop();
      const executed: string[] = [];
      const execute = async () => {
        executed.push(step);
        runStop.halt('KEY-1');
        return { exitCode: 1, message: 'killed' };
      };

      await driverWith(runStop, execute).drive(step, 'KEY-1', {});

      expect(executed).toEqual([step]);
    },
  );
});

describe('AgentLauncher with a Stop', () => {
  it('starts no agent once the intent is stored', async () => {
    const runStop = new RunStop();
    runStop.halt('KEY-1');
    const run = jest.fn();

    await expect(
      new AgentLauncher({ run } as never, runStop, memoryAgentSteps()).launch({ key: 'KEY-1' } as never),
    ).rejects.toBeInstanceOf(StepStopped);
    expect(run).not.toHaveBeenCalled();
  });
});
