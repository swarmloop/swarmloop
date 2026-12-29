import { ServicesFailed } from '../failed';
import { readCompose } from './read';
import type { ComposeReadDeps } from './read';
import { fakeDocker, fakeSpawn } from '../call/exec.spec-helpers';

const PROJECT = '{"services":{"db":{"image":"postgres:16"}}}';
const request = {
  repoPath: '/srv/checkouts/app',
  file: 'docker/compose.yaml',
  names: ['db', 'web'],
  runKey: 'PROJ-1',
  step: 'implement',
  attemptId: 'attempt-1',
};

function harness(docker = fakeDocker()) {
  const spawned = fakeSpawn();
  const keep = jest.fn((_what: string, text: string) => Promise.resolve(text));
  const deps: ComposeReadDeps = {
    sandbox: {
      spawnDocker: spawned.spawn as unknown as ComposeReadDeps['sandbox']['spawnDocker'],
      withDaemonPaths: async (mounts) => mounts.map((mount) => ({ ...mount, daemonPath: '/daemon/app' })),
      run: docker.docker,
    },
    image: 'swarmloop-service-tools',
    userId: 1001,
    keep,
  };
  return { deps, spawned, docker, keep };
}

async function finishWith(
  setup: ReturnType<typeof harness>,
  ending: { stdout?: string; stderr?: string; code: number | null },
) {
  const child = await setup.spawned.child(0);
  await child.finish(ending);
}

describe('readCompose', () => {
  it('runs compose in a no-network, read-only container with the repository at /work and no env', async () => {
    const setup = harness();
    const read = readCompose(setup.deps, request);
    await finishWith(setup, { stdout: PROJECT, code: 0 });
    await read;
    const args = setup.spawned.calls[0] ?? [];
    const name = args[args.indexOf('--name') + 1] ?? '';
    expect(name).toMatch(/^swarmloop-compose-read-[0-9a-f]{12}$/);
    expect(args).toEqual([
      'run',
      '--rm',
      '--name',
      name,
      '--label',
      'swarmloop.run=PROJ-1',
      '--label',
      'swarmloop.step=implement',
      '--label',
      'swarmloop.attempt=attempt-1',
      '--network',
      'none',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--user',
      '1001:1001',
      '--pids-limit',
      '1024',
      '--memory',
      '512m',
      '--mount',
      'type=bind,src=/daemon/app,dst=/work,readonly=true',
      '--workdir',
      '/work',
      'swarmloop-service-tools',
      'docker-compose',
      '-f',
      '/work/docker/compose.yaml',
      'config',
      '--format',
      'json',
      'db',
      'web',
    ]);
    expect(args).not.toContain('--env');
    expect(args).not.toContain('-e');
  });

  it('returns the project that compose printed', async () => {
    const setup = harness();
    const read = readCompose(setup.deps, request);
    await finishWith(setup, { stdout: PROJECT, code: 0 });
    await expect(read).resolves.toEqual({ services: { db: { image: 'postgres:16' } } });
  });

  it('reads each $$ that compose prints as one $, in every string value at any depth, and keeps the keys', async () => {
    const setup = harness();
    const read = readCompose(setup.deps, request);
    const printed = {
      services: {
        db: {
          command: ['sh', '-c', 'echo $$HOME'],
          healthcheck: { test: ['CMD-SHELL', 'test $$(id -u) -ge 0'] },
          environment: { A: 'a$$$$b', K$$: 'v' },
        },
      },
    };
    await finishWith(setup, { stdout: JSON.stringify(printed), code: 0 });
    await expect(read).resolves.toEqual({
      services: {
        db: {
          command: ['sh', '-c', 'echo $HOME'],
          healthcheck: { test: ['CMD-SHELL', 'test $(id -u) -ge 0'] },
          environment: { A: 'a$$b', K$$: 'v' },
        },
      },
    });
  });

  it('refuses a variable with neither a value nor a default, and names it, even when compose exits 0', async () => {
    const setup = harness();
    const read = readCompose(setup.deps, request);
    await finishWith(setup, {
      stdout: PROJECT,
      stderr: 'time="x" level=warning msg="The \\"DB_PASSWORD\\" variable is not set. Defaulting to a blank string."\n',
      code: 0,
    });
    await expect(read).rejects.toThrow(
      'the compose file docker/compose.yaml uses the variable DB_PASSWORD, which has neither a value nor a default',
    );
  });

  it('names every unset variable once', async () => {
    const setup = harness();
    const read = readCompose(setup.deps, request);
    const warning = (name: string) => `level=warning msg="The \\"${name}\\" variable is not set. Defaulting."\n`;
    const plain = (name: string) => `The "${name}" variable is not set. Defaulting to a blank string.\n`;
    await finishWith(setup, {
      stdout: PROJECT,
      stderr: warning('A_KEY') + plain('B_KEY') + warning('A_KEY'),
      code: 0,
    });
    await expect(read).rejects.toThrow('uses the variable A_KEY, B_KEY, which has neither');
  });

  it('is a ServicesFailed with the error output of compose when it exits with an error', async () => {
    const setup = harness();
    const read = readCompose(setup.deps, request);
    await finishWith(setup, { stderr: 'yaml: line 3: mapping values are not allowed\n', code: 1 });
    const failure = await read.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ServicesFailed);
    expect((failure as ServicesFailed).message).toBe(
      'the compose file docker/compose.yaml could not be read:\nyaml: line 3: mapping values are not allowed',
    );
  });

  it('refuses output that is not JSON', async () => {
    const setup = harness();
    const read = readCompose(setup.deps, request);
    await finishWith(setup, { stdout: 'not json', code: 0 });
    await expect(read).rejects.toThrow('compose did not print JSON');
  });

  it('is a ServicesFailed when docker cannot start the container', async () => {
    const setup = harness();
    setup.deps.sandbox.spawnDocker = () => {
      throw new Error('spawn docker ENOENT');
    };
    await expect(readCompose(setup.deps, request)).rejects.toThrow(
      'the compose file docker/compose.yaml could not be read:\nspawn docker ENOENT',
    );
  });

  it("hands compose's error output to the keeper, which says what it left out and where the whole is", async () => {
    const setup = harness();
    setup.keep.mockResolvedValue('… 3 earlier lines not shown; the whole output: /work/logs/compose-log.txt\nboom');
    const read = readCompose(setup.deps, request);
    await finishWith(setup, { stderr: 'a\nb\nc\nboom\n', code: 1 });
    expect(await read.catch((error: Error) => error.message)).toBe(
      'the compose file docker/compose.yaml could not be read:\n… 3 earlier lines not shown; the whole output: /work/logs/compose-log.txt\nboom',
    );
    expect(setup.keep).toHaveBeenCalledWith('compose', 'a\nb\nc\nboom');
  });

  it('hands the run halt to the client, and a halt ends the read with its reason and removes the container', async () => {
    const setup = harness();
    const spawn = jest.fn(setup.deps.sandbox.spawnDocker);
    setup.deps.sandbox.spawnDocker = spawn;
    const halt = new AbortController();
    setup.deps.signal = halt.signal;
    const reason = new Error('the run is stopped');
    const read = readCompose(setup.deps, request).catch((error: unknown) => error);
    const child = await setup.spawned.child(0);
    expect(spawn).toHaveBeenCalledWith(expect.any(Array), { signal: halt.signal });
    // What spawnDocker does with an aborted signal: the client is killed and ends with the signal's reason.
    halt.abort(reason);
    child.emit('error', reason);
    const failure = (await read) as ServicesFailed;
    expect(failure).toBeInstanceOf(ServicesFailed);
    expect(failure.message).toContain('the run is stopped');
    const name = (setup.spawned.calls[0] ?? [])[3];
    expect(setup.docker.calls).toEqual([['rm', '-f', '-v', name]]);
  });

  describe('at its time limit', () => {
    beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }));
    afterEach(() => jest.useRealTimers());

    /** A docker client that does not close after the kill, as one whose signal went to the container does not. */
    async function stubbornChild(setup: ReturnType<typeof harness>) {
      const child = await setup.spawned.child(0);
      child.kill = (signal = 'SIGTERM') => {
        child.signals.push(signal);
        return true;
      };
      return child;
    }

    it('stops a compose that does not end after 60 seconds and removes its container, though the client never closes', async () => {
      const setup = harness();
      const failed = readCompose(setup.deps, request).catch((error: unknown) => error);
      const child = await stubbornChild(setup);
      jest.advanceTimersByTime(60_000);
      expect(child.signals).toEqual(['SIGTERM']);
      const failure = (await failed) as ServicesFailed;
      expect(failure).toBeInstanceOf(ServicesFailed);
      expect(failure.message).toContain('did not end within 60 seconds');
      const name = (setup.spawned.calls[0] ?? [])[3];
      expect(setup.docker.calls).toEqual([['rm', '-f', '-v', name]]);
    });

    it('does not end the read before the removal of the container has ended', async () => {
      const setup = harness(fakeDocker(undefined, true));
      let outcome: unknown = 'pending';
      const read = readCompose(setup.deps, request).catch((error: unknown) => (outcome = error));
      const child = await stubbornChild(setup);
      jest.advanceTimersByTime(60_000);
      await setup.docker.called;
      await child.finish({ code: 137 });
      expect(outcome).toBe('pending');
      setup.docker.release();
      await read;
      expect(outcome).toBeInstanceOf(ServicesFailed);
    });

    it('is still a ServicesFailed at the limit when the removal of the container fails', async () => {
      const setup = harness(fakeDocker(new Error('no such container')));
      const failed = readCompose(setup.deps, request).catch((error: unknown) => error);
      await stubbornChild(setup);
      jest.advanceTimersByTime(60_000);
      expect(((await failed) as ServicesFailed).message).toContain('did not end within 60 seconds');
    });
  });
});
