import { mkdirSync } from 'fs';
import { mkdtemp, readFile, readdir } from 'fs/promises';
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
  it('resolves only after the log ending and the final session state are written', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-agent-writes-'));
    mkdirSync(join(root, 'data'), { recursive: true });
    writeCalls = 0;
    const outputFile = join(root, 'data', 'run1-implement-output.txt');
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
    const request = input(root, outputFile, { resumeChatId: null, sessionFile: delayed });
    await runner.run(request);
    expect(await readFile(outputFile, 'utf8')).toMatch(/process exited 0\n$/);
    expect((await readdir(join(root, 'data'))).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(await slot.read()).toMatchObject({ completed: true, chatId: 'chat-7', model: 'm' });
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
    await runner.run(
      input(root, join(root, 'data', 'turn-output.txt'), { resumeChatId: null, runKey: 'turn-1', chatKey: 'chat-a' }),
    );
    expect(launches[0].runKey).toBe('turn-1');
    expect(launches[0].statePath).toBe(join(root, 'data', 'runs', 'chat-a', 'agent-state', sessionHome('implement')));
    expect(launches[0].mounts).toContainEqual(runLogMount(root, 'turn-1'));
  });
});
