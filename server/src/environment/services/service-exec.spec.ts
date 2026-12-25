import { ServiceExec, type ExecCommand } from './service-exec';
import { fakeDocker, fakeSpawn } from './service-exec.spec-helpers';

const command = (more: Partial<ExecCommand> = {}): ExecCommand => ({
  service: 'db',
  container: 'swarmloop-check-r1-0-db',
  args: ['php', 'bin/console', 'cleanup'],
  timeoutMs: 5000,
  ...more,
});

function setup(options: { spawnFails?: Error; dockerFails?: Error } = {}) {
  const spawned = fakeSpawn(options.spawnFails);
  const docker = fakeDocker(options.dockerFails);
  return { spawned, docker, exec: new ServiceExec({ spawn: spawned.spawn, docker: docker.docker }) };
}

describe('ServiceExec', () => {
  beforeEach(() => {
    // Streams and promises need the real microtask queue and next tick; only the time limit is faked.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('runs docker exec with the environment, the container and the arguments in order, and writes the input', async () => {
    const { exec, spawned } = setup();
    const running = exec.run(command({ env: { TZ: 'UTC', MODE: 'x y' }, input: 'rows\n' }));
    expect(spawned.calls).toEqual([
      [
        'exec',
        '-i',
        '--env',
        'TZ=UTC',
        '--env',
        'MODE=x y',
        'swarmloop-check-r1-0-db',
        'php',
        'bin/console',
        'cleanup',
      ],
    ]);
    await spawned.children[0].finish({ code: 0 });
    await running;
    expect(await spawned.children[0].input).toBe('rows\n');
  });

  it('ends stdin with no input, so the command sees EOF', async () => {
    const { exec, spawned } = setup();
    const running = exec.run(command());
    await spawned.children[0].finish({ code: 0 });
    await running;
    expect(await spawned.children[0].input).toBe('');
  });

  it('answers the output, the error output and the exit code, and leaves no timer behind', async () => {
    const { exec, spawned, docker } = setup();
    const running = exec.run(command());
    await spawned.children[0].finish({ stdout: 'out\n', stderr: 'err\n', code: 3 });
    expect(await running).toEqual({ stdout: 'out\n', stderr: 'err\n', exitCode: 3, timedOut: false });
    expect(jest.getTimerCount()).toBe(0);
    expect(docker.calls).toEqual([]);
  });

  it('answers 1 for a command a signal ended', async () => {
    const { exec, spawned } = setup();
    const running = exec.run(command());
    await spawned.children[0].finish({ code: null });
    expect((await running).exitCode).toBe(1);
  });

  it('kills the command past its limit, restarts the container and says so', async () => {
    const { exec, spawned, docker } = setup();
    const running = exec.run(command({ timeoutMs: 5000 }));
    spawned.children[0].stdout.write('partial');
    jest.advanceTimersByTime(5000);
    expect(await running).toEqual({
      stdout: 'partial',
      stderr: '',
      exitCode: 124,
      timedOut: true,
      message: 'the command ran out of its 5 s limit; service db was restarted',
    });
    expect(spawned.children[0].signals).toEqual(['SIGKILL']);
    expect(docker.calls).toEqual([['restart', 'swarmloop-check-r1-0-db']]);
  });

  it('runs no restart before the limit', async () => {
    const { exec, spawned, docker } = setup();
    const running = exec.run(command({ timeoutMs: 5000 }));
    jest.advanceTimersByTime(4999);
    await spawned.children[0].finish({ code: 0 });
    await running;
    jest.advanceTimersByTime(10_000);
    expect(spawned.children[0].signals).toEqual([]);
    expect(docker.calls).toEqual([]);
  });

  it('kills the command of an aborted signal and restarts nothing', async () => {
    const { exec, spawned, docker } = setup();
    const abort = new AbortController();
    const running = exec.run(command({ signal: abort.signal }));
    abort.abort();
    const answer = await running;
    expect(spawned.children[0].signals).toEqual(['SIGKILL']);
    expect(answer.timedOut).toBe(false);
    expect(docker.calls).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('cuts an over-long output at 16 MiB and says how much is left out', async () => {
    const { exec, spawned } = setup();
    const running = exec.run(command());
    const size = 16 * 1024 * 1024;
    await spawned.children[0].finish({ stdout: 'a'.repeat(size + 25), code: 0 });
    const answer = await running;
    expect(answer.stdout.length).toBe(size + '\n[swarmloop: 25 more bytes of stdout left out]'.length);
    expect(answer.stdout.endsWith('a\n[swarmloop: 25 more bytes of stdout left out]')).toBe(true);
    expect(answer.stderr).toBe('');
  });

  it('counts the output that comes in later chunks past the cap and keeps none of it', async () => {
    const { exec, spawned } = setup();
    const running = exec.run(command());
    const child = spawned.children[0];
    child.stdout.write('a'.repeat(16 * 1024 * 1024));
    child.stdout.write('b'.repeat(4096));
    child.stdout.write('c'.repeat(6));
    await child.finish({ code: 0 });
    const answer = await running;
    expect(answer.stdout.endsWith('a\n[swarmloop: 4102 more bytes of stdout left out]')).toBe(true);
    expect(answer.stdout.includes('bb')).toBe(false);
  });

  it('rejects with the reason when the restart after a time-out fails', async () => {
    const { exec, spawned } = setup({ dockerFails: new Error('no such container') });
    const running = exec.run(command({ timeoutMs: 2000 }));
    const refused = expect(running).rejects.toThrow(
      'the command ran out of its 2 s limit; restarting service db failed: no such container',
    );
    jest.advanceTimersByTime(2000);
    await refused;
    expect(spawned.children[0].signals).toEqual(['SIGKILL']);
  });

  it('rejects when docker exec cannot start, whether spawn throws or the child reports it', async () => {
    const thrown = setup({ spawnFails: new Error('spawn docker ENOENT') });
    await expect(thrown.exec.run(command())).rejects.toThrow('docker exec could not start: spawn docker ENOENT');
    const reported = setup();
    const running = reported.exec.run(command());
    reported.spawned.children[0].emit('error', new Error('spawn docker EACCES'));
    await expect(running).rejects.toThrow('docker exec could not start: spawn docker EACCES');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('restarts a container with the runner of docker', async () => {
    const { exec, docker } = setup();
    await exec.restart('db', 'swarmloop-check-r1-0-db');
    expect(docker.calls).toEqual([['restart', 'swarmloop-check-r1-0-db']]);
  });

  it('rejects a restart that docker refuses, naming the service', async () => {
    const { exec } = setup({ dockerFails: new Error('daemon gone') });
    await expect(exec.restart('db', 'c')).rejects.toThrow('docker restart of service db failed: daemon gone');
  });
});
