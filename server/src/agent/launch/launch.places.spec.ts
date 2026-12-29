import { EventEmitter } from 'events';
import { mkdirSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { ContainerDropped, ContainerGate } from '../../sandbox/containers/container-gate';
import { heldSpawn } from '../../sandbox/containers/container-gate.spec-helpers';
import { RunningWork } from '../../sandbox/containers/running-work';
import { WorkRoom } from '../../sandbox/limits/work-room';
import { AgentProcessRunner } from '../run/runner';
import { RunStop } from '../run/stop';
import { config, fakeChild, input, pricedStored, sandbox, stubbornChild } from '../run/runner.spec-helpers';

type Child = EventEmitter;

const GB = 1024 ** 3;

/** Every way an agent start can wait or end, with one agent place: the place must be free once the launch is over. */
async function setup(
  children: (() => Promise<Child>)[],
  env: Parameters<typeof config>[1] = {},
  patch: Partial<Parameters<typeof input>[1]> = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-agent-places-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  const cfg = config(root, { AGENTS_PARALLEL: 1, ...env });
  const room = new WorkRoom(new RunningWork());
  room.useSize(() => ({ totalBytes: 14 * GB, cpus: 8 }));
  const gate = new ContainerGate(cfg, room);
  const spawn = jest.fn(heldSpawn(gate, () => (children.shift() as () => Promise<Child>)()));
  const clock = new FakeClock();
  const runner = new AgentProcessRunner(cfg, clock, sandbox(spawn), new RunStop(), pricedStored());
  const run = (more: Partial<Parameters<typeof input>[1]> = {}) =>
    runner.run(input(root, { resumeChatId: null, ...patch, ...more }));
  return { root, gate, run, clock, room, spawn };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const noPlace = { steps: [], running: 0 };
const placeOf = (gate: ContainerGate) => {
  const { steps, running } = gate.agentWait('run1');
  return { steps, running };
};

describe('an agent place after a launch ends', () => {
  it('takes no place for a start without one, and leaves the place of the start that holds it alone', async () => {
    const open = fakeChild([], 0);
    open.on = EventEmitter.prototype.on.bind(open);
    const { gate, run } = await setup([() => Promise.resolve(open), () => Promise.resolve(fakeChild(['x\n'], 0))]);
    const first = run();
    while (gate.agentWait('run1').running < 1) {
      await settle();
    }
    await run({ withoutPlace: true });
    expect(placeOf(gate)).toEqual({ steps: [], running: 1 });
    open.emit('close', 0);
    await first;
    expect(placeOf(gate)).toEqual(noPlace);
  });

  it('counts the need of a start in the room while it runs and gives it back when it ends', async () => {
    const open = fakeChild([], 0);
    open.on = EventEmitter.prototype.on.bind(open);
    const { gate, run, room } = await setup([() => Promise.resolve(open)]);
    const launched = run({ need: { memoryBytes: 3 * GB, cpus: 1 } });
    while (gate.agentWait('run1').running < 1) {
      await settle();
    }
    expect(room.view()?.freeBytes).toBe(11 * GB);
    open.emit('close', 0);
    await launched;
    expect(room.view()?.freeBytes).toBe(14 * GB);
  });

  it('joins a start the room already holds without taking a place, entering or leaving the room', async () => {
    const open = fakeChild([], 0);
    open.on = EventEmitter.prototype.on.bind(open);
    const joined = fakeChild([], 0);
    joined.on = EventEmitter.prototype.on.bind(joined);
    const { gate, run, room } = await setup([() => Promise.resolve(open), () => Promise.resolve(joined)]);
    const first = run();
    while (gate.agentWait('run1').running < 1) {
      await settle();
    }
    const start = 'run1/implement/services';
    room.enter(start, { memoryBytes: 5 * GB, cpus: 1 }, 'agent');
    const second = run({ withoutPlace: true, heldStart: start, need: { memoryBytes: 3 * GB, cpus: 1 } });
    while (gate.running() < 2) {
      await settle();
    }
    // Counted once: without the start id the launch would enter the room under its own id and take 3 GB more.
    expect(room.view()?.freeBytes).toBe(9 * GB);
    joined.emit('close', 0);
    await second;
    expect(room.has(start)).toBe(true);
    expect(room.view()?.freeBytes).toBe(9 * GB);
    open.emit('close', 0);
    await first;
  });

  it('comes back after a normal end', async () => {
    const { gate, run } = await setup([() => Promise.resolve(fakeChild(['x\n'], 0))]);
    await run();
    expect(placeOf(gate)).toEqual(noPlace);
  });

  it('comes back after a process that died', async () => {
    const child = fakeChild([], 0);
    child.on = EventEmitter.prototype.on.bind(child);
    const { gate, run } = await setup([() => Promise.resolve(child), () => Promise.resolve(fakeChild(['x\n'], 0))]);
    const ended = run();
    while (child.listenerCount('error') < 3) {
      await settle();
    }
    child.emit('error', Object.assign(new Error('gone'), { code: 'EPIPE' }));
    await ended;
    expect(placeOf(gate)).toEqual(noPlace);
  });

  it('comes back after a throw before the container starts', async () => {
    const { gate, run } = await setup([() => Promise.reject(new Error('docker run failed'))]);
    await expect(run()).rejects.toThrow('docker run failed');
    expect(placeOf(gate)).toEqual(noPlace);
  });

  it('comes back after a usage-limit end', async () => {
    const stream = `${JSON.stringify({ type: 'result', is_error: true, result: "You've hit your usage limit" })}\n`;
    const { gate, run } = await setup([() => Promise.resolve(fakeChild([stream], 1))]);
    await run();
    expect(placeOf(gate)).toEqual(noPlace);
  });

  it('is handed to the next start once a start held by the server pause goes on and ends', async () => {
    const { gate, run } = await setup([() => Promise.resolve(fakeChild(['x\n'], 0))]);
    gate.pause();
    const held = run();
    await settle();
    expect(gate.running()).toBe(0);
    gate.resume();
    await held;
    expect(placeOf(gate)).toEqual(noPlace);
  });

  it('is not held by a Stop that took a start out of the line', async () => {
    const open = fakeChild([], 0);
    open.on = EventEmitter.prototype.on.bind(open);
    const { gate, run } = await setup([() => Promise.resolve(open)]);
    const first = run();
    while (gate.agentWait('run1').running < 1) {
      await settle();
    }
    const second = run();
    while (gate.agentWait('run1').steps.length < 1) {
      await settle();
    }
    expect(gate.agentWait('run1').steps).toEqual(['implement']);
    gate.drop('run1');
    await expect(second).rejects.toBeInstanceOf(ContainerDropped);
    open.emit('close', 0);
    await first;
    expect(placeOf(gate)).toEqual(noPlace);
  });

  it('comes back after a result end whose docker client ignores SIGTERM', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const result = `${JSON.stringify({ type: 'result', result: 'done' })}\n`;
      const { gate, run } = await setup([() => Promise.resolve(stubbornChild([result]))]);
      const ended = run();
      let over = false;
      void ended.then(() => (over = true));
      while (!over) {
        await settle();
        await jest.advanceTimersByTimeAsync(1_000);
      }
      await ended;
      expect(placeOf(gate)).toEqual(noPlace);
    } finally {
      jest.useRealTimers();
    }
  });

  it('comes back after a throw once the container started', async () => {
    const { gate, run } = await setup([() => Promise.resolve(stubbornChild([]))]);
    const sessionFile = {
      read: () => Promise.resolve(null),
      save: () => Promise.resolve(),
      drop: () => Promise.resolve(),
      countLaunch: () => Promise.reject(new Error('count failed')),
    };
    await expect(run({ sessionFile })).rejects.toThrow('count failed');
    await settle();
    expect(placeOf(gate)).toEqual(noPlace);
  });

  it('comes back after a model host outage end', async () => {
    const stream = `${JSON.stringify({ type: 'result', is_error: true, terminal_reason: 'api_error', result: 'API Error: 502 ENOTFOUND api.anthropic.com' })}\n`;
    const { gate, run } = await setup([() => Promise.resolve(fakeChild([stream], 1))], {}, { runtime: 'claude' });
    const result = await run();
    expect(result.outage).toBeDefined();
    expect(placeOf(gate)).toEqual(noPlace);
  });

  it.each([
    ['time', {}, { timeLimitMs: 20_000 }],
    ['idle', { IDLE_TIMEOUT_MS: 10_000 }, {}],
  ] as const)('comes back after a %s kill', async (reason, env, patch) => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const child = stubbornChild(['{"type":"thinking","text":"x"}\n']);
      const killable = child as unknown as { kill: (signal: string) => boolean };
      const ignoring = killable.kill;
      killable.kill = (signal) => {
        if (signal === 'SIGTERM') setImmediate(() => child.emit('close', 143));
        return ignoring(signal);
      };
      const { gate, run, clock } = await setup([() => Promise.resolve(child)], env, { continuePrompt: null, ...patch });
      const ended = run();
      let over = false;
      void ended.then(() => (over = true));
      while (!over) {
        await settle();
        clock.advance(5_000);
        await jest.advanceTimersByTimeAsync(5_000);
      }
      expect((await ended).killReason).toBe(reason);
      expect(placeOf(gate)).toEqual(noPlace);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('the mounts of a read-only tree', () => {
  it('keeps a scratch mount writable in plan mode', async () => {
    const { run, spawn } = await setup(
      [() => Promise.resolve(fakeChild(['x\n'], 0))],
      { CODEX_API_KEY: 'codex-key' },
      {
        runtime: 'codex',
        mode: 'plan',
        mounts: [
          { hostPath: '/work/ordinary-tree', containerPath: '/work/ordinary' },
          { hostPath: '/work/scratch-copy', containerPath: '/work/scratch', scratch: true },
        ],
      },
    );
    await run();
    const launch = spawn.mock.calls[0][0] as { mounts: { containerPath: string; readonly?: boolean }[] };
    const mountAt = (containerPath: string) => launch.mounts.find((mount) => mount.containerPath === containerPath);
    expect(mountAt('/work/ordinary')?.readonly).toBe(true);
    expect(mountAt('/work/scratch')?.readonly).not.toBe(true);
  });
});
