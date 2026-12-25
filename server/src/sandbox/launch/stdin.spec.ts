import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import { SandboxService } from '../sandbox.service';

jest.mock('child_process', () => ({
  ...jest.requireActual<object>('child_process'),
  spawn: jest.fn(() => new EventEmitter()),
}));

describe('SandboxService stdin', () => {
  const stdinOf = (args: string[], ask?: { stdin?: boolean }) => {
    new SandboxService().spawnDocker(args, ask);
    const launched = jest.mocked(spawn).mock.lastCall?.[2] as { stdio: string[] };
    return launched.stdio[0];
  };

  it('opens a stdin pipe for a launch with -i, and no stdin for every other launch', () => {
    expect(stdinOf(['run', '--rm', '-i', '--name', 'one', 'image'])).toBe('pipe');
    expect(stdinOf(['run', '--rm', '--name', 'two', 'image', 'tool', '-i'])).toBe('ignore');
  });

  it('opens a stdin pipe for a command that asks for one, and for no other command without -i', () => {
    expect(stdinOf(['cp', '-', 'c:/etc'], { stdin: true })).toBe('pipe');
    expect(stdinOf(['cp', '-', 'c:/etc'])).toBe('ignore');
  });
});
