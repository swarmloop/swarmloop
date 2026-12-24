import { mkdirSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type * as FsPromises from 'fs/promises';
import { runLogMount } from '../../core/output/run-logs';
import { sessionHome } from '../../history/accounts/session-group';
import type { SandboxLaunch } from '../../sandbox/launch/launch';
import { SystemClock } from '../../core/clock';
import { AgentProcessRunner } from './runner';
import { RunStop } from './stop';
import type { SessionSlot } from './input';
import { sessionSlot } from './session';
import { memoryAgentSteps } from '../../testing/memory-agent-steps';
import { config, fakeChild, input, pricedStored, sandbox } from './runner.spec-helpers';

let writeCalls = 0;

jest.mock('fs/promises', () => {
  const actual = jest.requireActual<typeof FsPromises>('fs/promises');
  return {
    ...actual,
    // Earlier writes wait longer than later ones, so an unordered write lands last.
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      const turns = Math.max(1, 40 - 8 * writeCalls++);
      for (let turn = 0; turn < turns; turn += 1) {
        await new Promise<void>((done) => setImmediate(done));
      }
      return actual.writeFile(...args);
    },
  };
});

describe('AgentProcessRunner writes', () => {
  it('resolves only after the final session state is written', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-agent-writes-'));
    mkdirSync(join(root, 'data'), { recursive: true });
    writeCalls = 0;
    const stream = [
      `${JSON.stringify({ session_id: 'chat-7' })}\n`,
      `${JSON.stringify({ type: 'result', result: 'done' })}\n`,
    ];
    const spawn = jest.fn(() => Promise.resolve(fakeChild(stream, 0)));
    const runner = new AgentProcessRunner(
      config(root),
      new SystemClock(),
      sandbox(spawn),
      new RunStop(),
      pricedStored(),
    );
    // Earlier saves wait longer than later ones, so an unordered save lands last.
    const slot = sessionSlot(memoryAgentSteps(), { runKey: 'run1', chatKey: 'run1', home: 'plan', runtime: 'cursor' });
    let saves = 0;
    const delayed: SessionSlot = {
      ...slot,
      save: async (state) => {
        const turns = Math.max(1, 40 - 8 * saves++);
        for (let turn = 0; turn < turns; turn += 1) {
          await new Promise<void>((done) => setImmediate(done));
        }
        await slot.save(state);
      },
    };
    const request = input(root, { resumeChatId: null, sessionFile: delayed });
    const result = await runner.run(request);
    expect(result.output).toMatch(/process exited 0\n$/);
    expect(await slot.read()).toMatchObject({ completed: true, chatId: 'chat-7', model: 'm' });
  });

  it('saves the session twice for a stream of 1000 lines of one chat', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-agent-once-'));
    mkdirSync(join(root, 'data'), { recursive: true });
    const stream = [
      ...Array.from({ length: 1000 }, () => `${JSON.stringify({ session_id: 'chat-7' })}\n`),
      `${JSON.stringify({ type: 'result', result: 'done' })}\n`,
    ];
    const spawn = jest.fn(() => Promise.resolve(fakeChild(stream, 0)));
    const runner = new AgentProcessRunner(
      config(root),
      new SystemClock(),
      sandbox(spawn),
      new RunStop(),
      pricedStored(),
    );
    const slot = sessionSlot(memoryAgentSteps(), { runKey: 'run1', chatKey: 'run1', home: 'plan', runtime: 'cursor' });
    let saves = 0;
    const counting: SessionSlot = {
      ...slot,
      save: async (state) => {
        saves += 1;
        await slot.save(state);
      },
    };
    await runner.run(input(root, { resumeChatId: null, sessionFile: counting }));
    expect(saves).toBe(2);
    expect(await slot.read()).toMatchObject({ chatId: 'chat-7', completed: true });
  });

  it('keeps the CLI state under the chat key and the run log under the run key', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-agent-chat-'));
    mkdirSync(join(root, 'data'), { recursive: true });
    const launches: SandboxLaunch[] = [];
    const spawn = jest.fn((launch: SandboxLaunch) => {
      launches.push(launch);
      return Promise.resolve(fakeChild([`${JSON.stringify({ type: 'result', result: 'done' })}\n`], 0));
    });
    const runner = new AgentProcessRunner(
      config(root),
      new SystemClock(),
      sandbox(spawn),
      new RunStop(),
      pricedStored(),
    );
    await runner.run(input(root, { resumeChatId: null, runKey: 'turn-1', chatKey: 'chat-a' }));
    expect(launches[0].runKey).toBe('turn-1');
    expect(launches[0].statePath).toBe(join(root, 'data', 'runs', 'chat-a', 'agent-state', sessionHome('implement')));
    expect(launches[0].mounts).toContainEqual(runLogMount(root, 'turn-1'));
  });
});
