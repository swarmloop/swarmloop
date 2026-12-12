import { EventEmitter } from 'events';
import { CursorRuntime } from '../../integrations/agent-runtime/cursor/cursor.runtime';
import type { SandboxService } from '../../sandbox/sandbox.service';
import { sandboxModelLister } from './model-list';

describe('sandboxModelLister', () => {
  const mount = { hostPath: '/tmp/state', containerPath: '/work' };
  const credential = { name: 'CURSOR_API_KEY', value: 'key' };

  function fakeSandbox(output: string, code: number) {
    const launches: { command: string[]; runtime: string }[] = [];
    const sandbox = {
      spawn: (launch: { command: string[]; runtime: string }) => {
        launches.push(launch);
        const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
        setImmediate(() => {
          child.stdout.emit('data', Buffer.from(output));
          child.emit('close', code);
        });
        return Promise.resolve(child);
      },
    } as unknown as SandboxService;
    return { sandbox, launches };
  }

  it('runs the list command of the runtime in its own image and returns what it prints', async () => {
    const { sandbox, launches } = fakeSandbox('grok-4.7 - Grok 4.7\n', 0);
    const list = sandboxModelLister(sandbox, new CursorRuntime(), credential, mount);
    expect(await list()).toBe('grok-4.7 - Grok 4.7\n');
    expect(launches[0]).toMatchObject({ runtime: 'cursor', command: ['agent', '--list-models'] });
  });

  it('fails when the command exits with an error', async () => {
    const { sandbox } = fakeSandbox('', 1);
    await expect(sandboxModelLister(sandbox, new CursorRuntime(), credential, mount)()).rejects.toThrow('exited');
  });
});
