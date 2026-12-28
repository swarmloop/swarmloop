import { EventEmitter } from 'events';
import { AppConfig } from '../config/env/env';
import { testEnv } from '../config/env/env.spec-helpers';
import { StepStopped } from '../agent/run/step-stopped';
import { rawEnv } from '../config/env/process-env';
import { resolveRepoRoot } from '../config/env/repo-root';
import { settleAfterHalt } from '../testing/halt-clock.spec-helpers';
import { emptyWorkPath } from './mounts/empty-work-mount';
import { SandboxService } from './sandbox.service';

jest.mock('child_process', () => ({ execFile: jest.fn(), spawn: jest.fn() }));

function sandbox(): SandboxService {
  return new SandboxService(new AppConfig(testEnv({ RESERVE_MEMORY_GB: 1 })));
}

/** The docker child spawns: a start that gets to one starts a container. */
const dockerChildren = () => jest.requireMock<{ spawn: jest.Mock }>('child_process').spawn;

/** A docker whose `verb` call hangs until the test ends, and whose other calls answer at once. `reached` resolves when it hangs. */
function hangingDocker(verb: string) {
  let arrived: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    arrived = () => resolve();
  });
  const docker = jest.fn((args: string[]) => {
    if (args[0] !== verb) return Promise.resolve('');
    arrived();
    return new Promise<string>(() => undefined);
  });
  return { docker, reached };
}

/** A launch with the one mount a container with no checkout gets: the empty work folder of the server. */
function launch(allowHosts: string[]): Parameters<SandboxService['spawn']>[0] {
  const emptyWork = emptyWorkPath(resolveRepoRoot(rawEnv().SWARMLOOP_ROOT, __dirname));
  return {
    runtime: 'codex',
    runKey: 'r1',
    step: 'implement',
    attemptId: '',
    mounts: [{ hostPath: emptyWork, containerPath: '/work', readonly: true }],
    allowHosts,
    command: [],
    userId: 1000,
  };
}

describe('SandboxService halt', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }));
  afterEach(() => jest.useRealTimers());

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

  it('ends a start whose signal is already aborted before any container starts', async () => {
    dockerChildren().mockClear();
    const service = sandbox();
    service.useDocker(hangingDocker('network').docker);
    const controller = new AbortController();
    const reason = new StepStopped();
    controller.abort(reason);
    const starting = service.spawn(launch(['localhost']), undefined, controller.signal);
    expect(await settleAfterHalt(controller, reason, starting)).toEqual({ value: reason });
    expect(dockerChildren()).not.toHaveBeenCalled();
  });

  it('ends a start that waits on a hanging network check within ten seconds with the halt reason, and starts no container', async () => {
    dockerChildren().mockClear();
    const { docker, reached } = hangingDocker('network');
    const service = sandbox();
    service.useDocker(docker);
    const controller = new AbortController();
    const reason = new StepStopped();
    const starting = service.spawn(launch(['localhost']), undefined, controller.signal);
    await reached;
    expect(await settleAfterHalt(controller, reason, starting)).toEqual({ value: reason });
    expect(dockerChildren()).not.toHaveBeenCalled();
  });
});
