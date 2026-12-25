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
import { ContainerGate } from '../../../sandbox/containers/container-gate';
import type { AgentHold } from '../../../sandbox/containers/container-gate';
import { emptyResult } from '../../../testing/result-answer';
import type { AgentLaunchRequest } from './agent-launch-request';
import { AgentLauncher } from './agent-launcher';
import { StartWaits } from './start-waits';

const PLACE = 'Waiting for a free agent place (1 of 1 busy)';
const KEY = 'K';

/** A launcher over the real gate and the real start waits. With `failFirst`, its first launch throws before it spawns; the next ones wait for a place. */
function setup(failFirst = true) {
  const gate = new ContainerGate(new AppConfig(testEnv({ AGENTS_PARALLEL: 1 })));
  const startWaits = new StartWaits(gate, undefined as never);
  startWaits.onModuleInit();
  let waiting!: () => void;
  const reachedGate = new Promise<void>((resolve) => (waiting = resolve));
  let launches = 0;
  const waited: string[] = [];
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
        onWait: () => {
          waited.push(input.runKey);
          tell();
          waiting();
        },
      });
      tell();
      await Promise.all(told);
      release();
      return { ...emptyResult('time', 0, 1, '2026-01-01T00:00:00.000Z'), killReason: null };
    },
  } as unknown as AgentProcessRunner;
  const launcher = new AgentLauncher(
    agent,
    new RunStop(),
    memoryAgentSteps(),
    undefined,
    undefined,
    undefined,
    undefined,
    startWaits,
  );
  return { gate, launcher, reachedGate, waited };
}

/** A launch of the key, with the store its owner writes the start wait through, and what that store was given. */
function launchOf(
  key = KEY,
  step = 'plan',
  call?: AgentLaunchRequest['call'],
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
      recordStartWait: (wait: StateReason | null) => {
        written.push(wait);
        return Promise.resolve();
      },
    } as unknown as RunEntity,
    key,
    step,
    ...(call ? { call } : {}),
    mode: 'agent',
    tools: 'all' as AgentLaunchRequest['tools'],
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

    it('runs a step launch whose place is held, and its relaunch after a failed first launch, without a place', async () => {
      const { gate, launcher, waited } = setup();
      const release = await busy(gate);
      const held = launchOf('held', 'implement');
      held.request.placeHeld = true;
      await expect(launcher.launch(held.request)).rejects.toThrow('docker is down');
      await launcher.launch(held.request);
      expect(waited).toEqual([]);
      expect(held.written).toEqual([]);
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
