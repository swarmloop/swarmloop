import { EventEmitter } from 'events';
import { AppConfig } from '../config/env/env';
import { testEnv } from '../config/env/env.spec-helpers';
import { StepStopped } from '../agent/run/step-stopped';
import { SandboxService } from './sandbox.service';

jest.mock('child_process', () => ({ execFile: jest.fn(), spawn: jest.fn() }));

function sandbox(): SandboxService {
  return new SandboxService(new AppConfig(testEnv({ RESERVE_MEMORY_GB: 1 })));
}

describe('SandboxService halt', () => {
  it('ends a docker call with the signal reason when the signal aborts', async () => {
    const { execFile } = jest.requireMock<{ execFile: jest.Mock }>('child_process');
    execFile.mockImplementation(
      (_file: string, _args: string[], options: { signal: AbortSignal }, callback: (error: Error) => void) => {
        options.signal.addEventListener('abort', () => callback(new Error('aborted')));
      },
    );
    const controller = new AbortController();
    const reason = new StepStopped();
    const call = sandbox().run(['ps'], undefined, controller.signal);
    controller.abort(reason);
    await expect(call).rejects.toBe(reason);
  });

  it('kills a docker child when its signal aborts, and ends it with the signal reason', async () => {
    const { spawn } = jest.requireMock<{ spawn: jest.Mock }>('child_process');
    const child = Object.assign(new EventEmitter(), { kill: jest.fn() });
    spawn.mockReturnValue(child);
    const controller = new AbortController();
    sandbox().spawnDocker(['run', '--name', 'step'], { signal: controller.signal });
    const ended = new Promise((resolve) => child.once('error', resolve));
    const reason = new StepStopped();
    controller.abort(reason);
    await expect(ended).resolves.toBe(reason);
    expect(child.kill).toHaveBeenCalled();
  });

  it('ends a docker child whose signal was already aborted, once its caller listens', async () => {
    const { spawn } = jest.requireMock<{ spawn: jest.Mock }>('child_process');
    const child = Object.assign(new EventEmitter(), { kill: jest.fn() });
    spawn.mockReturnValue(child);
    const controller = new AbortController();
    const reason = new StepStopped();
    controller.abort(reason);
    sandbox().spawnDocker(['run', '--name', 'step'], { signal: controller.signal });
    const ended = new Promise((resolve) => child.once('error', resolve));
    await expect(ended).resolves.toBe(reason);
  });
});
