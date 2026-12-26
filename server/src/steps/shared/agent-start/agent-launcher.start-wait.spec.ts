import { memoryAgentSteps } from '../../../testing/memory-agent-steps';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AgentProcessRunner, AgentRunInput } from '../../../agent/run/runner';
import { RunStop } from '../../../agent/run/stop';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { StateReason } from '../../../contract/states/run-state';
import type { RunEntity } from '../../../history/entities';
import { backgroundWork } from '../../../core/runtime/background-work';
import { keptNeed } from '../../../history/stats/kept-needs';
import type { WorkKey } from '../../../history/stats/kept-needs';
import type { KeptNeedsRepository } from '../../../history/stats/kept-needs.repository';
import { ContainerGate } from '../../../sandbox/containers/container-gate';
import type { AgentHold } from '../../../sandbox/containers/container-gate';
import { RunningWork } from '../../../sandbox/containers/running-work';
import { WorkRoom } from '../../../sandbox/limits/work-room';
import { emptyResult } from '../../../testing/result-answer';
import type { AgentLaunchRequest } from './agent-launch-request';
import { AgentLauncher } from './agent-launcher';
import { StartWaits } from './start-waits';

/** Lets the launches that can go on do so, until the state the test waits for holds. */
async function until(done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 200 && !done(); turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  expect(done()).toBe(true);
}

const PLACE = 'Waiting for a free agent place (1 of 1 busy)';
const KEY = 'K';

const GB = 1024 ** 3;

interface SetupOptions {
  /** The AGENTS_PARALLEL of the gate (1 by default); the tests of the room set none. */
  parallel?: number | 'unset';
  /** The kept peaks every key has, in bytes. Without them each key has its starting need. */
  peaks?: number[];
  /** Each launch runs until the test finishes it, instead of ending at once. */
  hold?: boolean;
}

/**
 * A launcher over the real gate, the real room and the real start waits, on 14 GB and 8 CPUs. With `failFirst`, its first
 * launch throws before it spawns; the next ones wait for a place.
 */
function setup(failFirst = true, options: SetupOptions = {}) {
  const room = new WorkRoom(new RunningWork());
  room.useSize(() => ({ totalBytes: 14 * GB, cpus: 8 }));
  const gate = new ContainerGate(
    new AppConfig(testEnv({ AGENTS_PARALLEL: options.parallel === 'unset' ? undefined : (options.parallel ?? 1) })),
    room,
  );
  const startWaits = new StartWaits(gate, undefined as never);
  startWaits.onModuleInit();
  let waiting!: () => void;
  const reachedGate = new Promise<void>((resolve) => (waiting = resolve));
  let launches = 0;
  const waited: string[] = [];
  const running: string[] = [];
  const freeWhileRunning: (number | undefined)[] = [];
  const finishers = new Map<string, () => void>();
  const agent = {
    run: async (input: AgentRunInput) => {
      launches += 1;
      if (failFirst && launches === 1) {
        throw new Error('docker is down');
      }
      // As AgentLaunch tells its owner: when the start waits, and once more when the spawn is over.
      const told: Promise<void>[] = [];
      const tell = (): void => {
        told.push(input.onStartWait?.() ?? Promise.resolve());
      };
      const release = await gate.admit(tell, input.runKey, {
        step: input.step,
        withoutPlace: input.withoutPlace,
        need: input.need,
        start: input.heldStart,
        onWait: () => {
          waited.push(input.runKey);
          tell();
          waiting();
        },
      });
      tell();
      await Promise.all(told);
      freeWhileRunning.push(room.view()?.freeBytes);
      if (options.hold) {
        const finished = new Promise<void>((resolve) => finishers.set(input.runKey, resolve));
        running.push(input.runKey);
        await finished;
        running.splice(running.indexOf(input.runKey), 1);
      }
      release();
      return { ...emptyResult('time', 0, 1, '2026-01-01T00:00:00.000Z'), killReason: null };
    },
  } as unknown as AgentProcessRunner;
  const loaded: WorkKey[] = [];
  const keptNeeds = {
    load: (keys: WorkKey[]) => {
      loaded.push(...keys);
      return Promise.resolve();
    },
    need: (key: WorkKey, writes: boolean) => keptNeed(options.peaks ?? [], undefined, key, writes),
  } as unknown as KeptNeedsRepository;
  const launcher = new AgentLauncher(
    agent,
    new RunStop(),
    memoryAgentSteps(),
    undefined,
    undefined,
    undefined,
    undefined,
    startWaits,
    undefined,
    undefined,
    keptNeeds,
  );
  const finish = (key: string): void => finishers.get(key)?.();
  return { gate, room, launcher, reachedGate, waited, running, loaded, freeWhileRunning, finish };
}

/** A launch of the key, with the store its owner writes the start wait through, and what that store was given. */
function launchOf(
  key = KEY,
  step = 'plan',
  call?: AgentLaunchRequest['call'],
  more: { tools?: AgentLaunchRequest['tools']; projects?: string; heldStart?: string } = {},
): { request: AgentLaunchRequest; written: (StateReason | null)[] } {
  const written: (StateReason | null)[] = [];
  const request: AgentLaunchRequest = {
    root: mkdtempSync(join(tmpdir(), 'swarmloop-start-wait-')),
    run: {
      id: 1,
      key,
      agentCalls: 0,
      spentUsd: 0,
      activeAttempt: null,
      projects: more.projects,
      recordStartWait: (wait: StateReason | null) => {
        written.push(wait);
        return Promise.resolve();
      },
    } as unknown as RunEntity,
    key,
    step,
    ...(call ? { call } : {}),
    mode: 'agent',
    tools: more.tools ?? ('all' as AgentLaunchRequest['tools']),
    ...(more.heldStart ? { heldStart: more.heldStart } : {}),
    runtime: 'cursor',
    model: 'm',
    timeLimitMs: 1000,
    prompt: 'PROMPT',
    workspace: '/work/x',
    mounts: [],
  };
  return { request, written };
}

describe('AgentLauncher start wait', () => {
  it('ends the start wait of a launch that throws before it spawns, so the next launch of the key writes its wait through its own store', async () => {
    const { gate, launcher, reachedGate } = setup();
    const hold: AgentHold = { step: 'implement', onWait: () => undefined };
    const release = await gate.admit(jest.fn(), 'other', hold);
    const first = launchOf();
    await expect(launcher.launch(first.request)).rejects.toThrow('docker is down');
    const second = launchOf();
    const launched = launcher.launch(second.request);
    await reachedGate;
    await backgroundWork.settled();
    expect(second.written).toEqual([{ code: 'AGENT_PLACE', message: PLACE }]);
    expect(first.written).toEqual([]);
    release();
    await launched;
    await backgroundWork.settled();
    expect(second.written.at(-1)).toBeNull();
    expect(first.written).toEqual([]);
  });

  describe('with every agent place taken', () => {
    const busy = (gate: ContainerGate) =>
      gate.admit(jest.fn(), 'other', { step: 'implement', onWait: () => undefined });

    it('runs a backlog planner turn and a reply of the run planner without a place, and keeps a plan start in the line', async () => {
      const { gate, launcher, reachedGate, waited } = setup(false);
      const release = await busy(gate);
      const turn = launchOf('turn-1', 'backlog-plan');
      const reply = launchOf('reply', 'plan', { purpose: 'answer-reviewer' });
      await launcher.launch(turn.request);
      await launcher.launch(reply.request);
      expect(waited).toEqual([]);
      expect(turn.written).toEqual([]);
      expect(reply.written).toEqual([]);
      const plan = launchOf('plan-run');
      const launched = launcher.launch(plan.request);
      await reachedGate;
      await backgroundWork.settled();
      expect(waited).toEqual(['plan-run']);
      expect(plan.written).toEqual([{ code: 'AGENT_PLACE', message: PLACE }]);
      release();
      await launched;
    });

    it('runs a launch that joins the services start held in the room, and its relaunch after a failed first launch, without a place or a second count', async () => {
      const { gate, room, launcher, waited, freeWhileRunning } = setup();
      const release = await busy(gate);
      const start = 'held/implement/services';
      room.enter(start, { memoryBytes: 5 * GB, cpus: 1 }, 'agent');
      const held = launchOf('held', 'implement', undefined, { heldStart: start });
      await expect(launcher.launch(held.request)).rejects.toThrow('docker is down');
      await launcher.launch(held.request);
      expect(waited).toEqual([]);
      expect(held.written).toEqual([]);
      expect(freeWhileRunning).toEqual([9 * GB]);
      expect(room.has(start)).toBe(true);
      release();
    });

    it('runs a planner turn with its need counted in the room, and writes no wait', async () => {
      const { gate, room, launcher, waited, running, freeWhileRunning, finish } = setup(false, { hold: true });
      const release = await busy(gate);
      const turn = launchOf('turn-1', 'backlog-plan', undefined, { tools: 'read' });
      const launched = launcher.launch(turn.request);
      await until(() => running.includes('turn-1'));
      expect(freeWhileRunning[0]).toBeCloseTo(14 * GB - 0.3 * GB, -3);
      expect(room.view()?.freeBytes).toBe(freeWhileRunning[0]);
      finish('turn-1');
      await launched;
      expect(waited).toEqual([]);
      expect(turn.written).toEqual([]);
      expect(room.view()?.freeBytes).toBe(14 * GB);
      release();
    });

    it('still holds a planner start while the server is paused, and runs it after resume', async () => {
      const { gate, launcher } = setup(false);
      await busy(gate);
      gate.pause();
      const part = launchOf('part', 'plan', { purpose: 'answer-part' });
      let ended = false;
      const launched = launcher.launch(part.request).then(() => (ended = true));
      await new Promise((resolve) => setImmediate(resolve));
      expect(ended).toBe(false);
      gate.resume();
      await launched;
      expect(part.written).toContainEqual(expect.objectContaining({ code: 'SERVER_PAUSE' }));
    });
  });
});

describe('AgentLauncher start by the room', () => {
  const request = (key: string, tools: AgentLaunchRequest['tools'], step: string) =>
    launchOf(key, step, undefined, { tools, projects: 'billing-api' });

  it('loads the kept need of the agent key, waits with the memory text while the room is short, and starts when it frees', async () => {
    const { gate, launcher, loaded, running, finish } = setup(false, {
      parallel: 'unset',
      peaks: [9 * GB],
      hold: true,
    });
    const other = await gate.admit(jest.fn(), 'other', {
      step: 'implement',
      onWait: () => undefined,
      need: { memoryBytes: 6 * GB, cpus: 1 },
    });
    const implement = request('impl', 'write', 'implement');
    const launched = launcher.launch(implement.request);
    await until(() => implement.written.length > 0);
    await backgroundWork.settled();
    expect(loaded).toEqual([{ repository: 'billing-api', kind: 'agent', name: 'implement' }]);
    expect(implement.written).toEqual([
      { code: 'AGENT_PLACE', message: 'waiting for memory: needs 9.0 GB, 8.0 GB free' },
    ]);
    expect(running).toEqual([]);
    other();
    await until(() => running.includes('impl'));
    finish('impl');
    await launched;
    await backgroundWork.settled();
    expect(implement.written.at(-1)).toBeNull();
  });

  describe('with no number set and no kept peaks', () => {
    it('bounds twenty reviewers by the CPU and eight implement agents by their memory', async () => {
      const { launcher, running, waited, finish } = setup(false, { parallel: 'unset', hold: true });
      const reviewers = Array.from({ length: 20 }, (_, index) => request(`run-${index}`, 'read', 'code-review'));
      const launched: Promise<unknown>[] = [];
      for (const [index, reviewer] of reviewers.entries()) {
        launched.push(launcher.launch(reviewer.request));
        await until(() => running.includes(`run-${index}`) || waited.includes(`run-${index}`));
      }
      expect(running).toHaveLength(8);
      finish('run-0');
      await until(() => running.includes('run-8'));
      expect(running).toHaveLength(8);
      for (let index = 1; index < 20; index += 1) {
        await until(() => running.includes(`run-${index}`));
        finish(`run-${index}`);
      }
      await Promise.all(launched);

      const agents = Array.from({ length: 8 }, (_, index) => request(`impl-${index}`, 'write', 'implement'));
      const ends = agents.map((agent) => launcher.launch(agent.request));
      await until(() => running.length === 4 && agents.slice(4).every((agent) => agent.written.length > 0));
      await backgroundWork.settled();
      expect(running).toHaveLength(4);
      for (const agent of agents.slice(4)) {
        expect(agent.written[0]).toEqual({
          code: 'AGENT_PLACE',
          message: expect.stringContaining('waiting for memory'),
        });
      }
      for (let index = 0; index < 8; index += 1) {
        await until(() => running.includes(`impl-${index}`));
        finish(`impl-${index}`);
      }
      await Promise.all(ends);
    });
  });
});
