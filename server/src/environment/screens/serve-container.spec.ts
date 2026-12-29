import { readFileSync } from 'fs';
import { join } from 'path';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { delay } from '../../core/runtime/delay';
import { settleAfterHalt } from '../../testing/halt-clock.spec-helpers';
import { envArgs } from '../../sandbox/launch/guard';
import { serveOn } from './serve-container';
import { BUILD, NAME, setupServing as setup, type ServingOptions } from './serve-container.spec-helpers';

describe('serveOn', () => {
  it('starts the check image on the check network with the serve command and the worktree, and only there', async () => {
    const { deps, network, launches } = setup();
    await serveOn(network, deps, () => Promise.resolve());
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({
      step: 'checks-screens',
      network: 'swarmloop-check-r1-1',
      allowHosts: [],
      project: { image: 'node:22', shell: 'npm run serve' },
      mounts: [expect.objectContaining({ hostPath: '/tmp/worktrees/r1/demo', containerPath: '/work/demo' })],
    });
  });

  describe('beside the place of a check', () => {
    const checkPlace = { place: 3, cpuSlice: { cores: [4, 5] } };

    it('runs the build and the serve container in its place, on its cores', async () => {
      const { deps, network, launches } = setup({ build: { output: 'built', code: 0 } });
      await serveOn(network, { ...deps, checkPlace }, () => Promise.resolve());
      expect(launches).toHaveLength(2);
      for (const launch of launches) {
        expect(launch).toMatchObject({ checkPlace: 3, cpuSlice: { cores: [4, 5] } });
      }
    });

    it('holds no place for a capture, which gives none', async () => {
      const { deps, network, launches } = setup({ build: { output: 'built', code: 0 } });
      await serveOn(network, deps, () => Promise.resolve());
      expect(launches).toHaveLength(2);
      for (const launch of launches) {
        expect(launch).not.toHaveProperty('checkPlace');
        expect(launch).not.toHaveProperty('cpuSlice');
      }
    });
  });

  it('gives the serve command the steady seed, clock and time zone', async () => {
    const { deps, network, launches } = setup();
    await serveOn(network, deps, () => Promise.resolve());
    expect(launches[0]?.env).toEqual(
      expect.arrayContaining([
        { name: 'SWARMLOOP_SEED', value: '1' },
        { name: 'SWARMLOOP_NOW', value: '2026-01-01T12:00:00.000Z' },
        { name: 'TZ', value: 'UTC' },
      ]),
    );
  });

  it('keeps a long repository folder name working, and gives each indexed serve a folder of its own', async () => {
    const long = setup();
    long.deps.mount = { hostPath: `/tmp/worktrees/r1/${'x'.repeat(49)}`, containerPath: '/work/demo' };
    await serveOn(long.network, long.deps, () => Promise.resolve());
    expect(long.launches).toHaveLength(1);
    const folderOf = async (index?: number): Promise<string | undefined> => {
      const { deps, network, launches } = setup();
      await serveOn(network, { ...deps, index }, () => Promise.resolve());
      return launches[0]?.tmp?.hostPath.split('/').at(-1);
    };
    expect(await folderOf()).toBe('screens-demo');
    expect(await folderOf(2)).toBe('screens-demo-2');
  });

  it('hands over the app on the container address once it answers after some tries', async () => {
    const { deps, network, calls } = setup({ failures: 2 });
    const outcome = await serveOn(network, deps, (served) => Promise.resolve(`${served.address} ${served.base}`));
    expect(outcome).toEqual({ ok: true, value: '10.9.0.7 http://10.9.0.7:3921/' });
    const asked = calls.filter((call) => call.at(-2) === 'sh');
    expect(asked).toHaveLength(3);
    expect(asked[0]?.at(-1)).toBe('http://10.9.0.7:3921/');
  });

  describe('with a screens url that names a service', () => {
    const named = { url: 'http://web:8080' };

    it('asks the service for the app and hands over its address and base, with the serve command still run', async () => {
      const { deps, network, calls, launches } = setup({ failures: 1 });
      const outcome = await serveOn(
        network,
        { ...deps, screens: { ...deps.screens, ...named }, services: ['web'] },
        (served) => Promise.resolve(`${served.address} ${served.base}`),
      );
      expect(outcome).toEqual({ ok: true, value: '10.9.0.8 http://10.9.0.8:8080/' });
      const asked = calls.filter((call) => call.at(-2) === 'sh');
      expect(asked.map((call) => call.at(-1))).toEqual(['http://10.9.0.8:8080/', 'http://10.9.0.8:8080/']);
      expect(asked[0]).toContain(NAME);
      expect(launches.map((launch) => launch.project?.shell)).toEqual(['npm run serve']);
    });

    it('serves from the container as before when the host is no service of the project', async () => {
      const { deps, network } = setup();
      const outcome = await serveOn(
        network,
        { ...deps, screens: { ...deps.screens, ...named }, services: ['db'] },
        (served) => Promise.resolve(`${served.address} ${served.base}`),
      );
      expect(outcome).toEqual({ ok: true, value: '10.9.0.7 http://10.9.0.7:8080/' });
    });
  });

  it('fails with the output of a serve command that exits first, and does not hand the app over', async () => {
    const { deps, network, sandbox } = setup({ failures: Infinity, exits: { output: 'port in use', code: 3 } });
    const use = jest.fn();
    const outcome = await serveOn(network, deps, use);
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? '' : outcome.log).toContain('exit 3');
    expect(outcome.ok ? '' : outcome.log).toContain('port in use');
    expect(use).not.toHaveBeenCalled();
    expect(sandbox.kill).toHaveBeenCalledWith(NAME);
  });

  it('gives up after its bound and says how often it asked and what the last answer was', async () => {
    const { deps, network } = setup({ failures: Infinity });
    const outcome = await serveOn(network, deps, () => Promise.resolve());
    expect(outcome.ok).toBe(false);
    const log = outcome.ok ? '' : outcome.log;
    expect(log).toContain('did not answer within 90 s');
    expect(log).toMatch(/asked \d+ times/);
    expect(log).toContain('Failed to connect');
  });

  describe('with a screens build', () => {
    const shellOf = (launches: { project?: { shell?: string } }[]) => launches.map((launch) => launch.project?.shell);

    it('runs the build to its end before it starts the app, and a build longer than the start wait still lets the app start and be probed', async () => {
      const { deps, network, launches, calls } = setup({
        failures: 2,
        build: { output: 'built', code: 0, takesMs: 120_000 },
      });
      const outcome = await serveOn(network, deps, (served) => Promise.resolve(served.address));
      expect(outcome).toEqual({ ok: true, value: '10.9.0.7' });
      expect(shellOf(launches)).toEqual([BUILD, 'npm run serve']);
      expect(calls.filter((call) => call.at(-2) === 'sh')).toHaveLength(3);
    });

    it('launches the build with no network and no extra environment, so the launch guard lets it through', async () => {
      const { deps, network, launches } = setup({ build: { output: 'built', code: 0 } });
      await serveOn(network, deps, () => Promise.resolve());
      const [build, serve] = launches;
      expect(build?.project?.shell).toBe(BUILD);
      expect(build?.network).toBeUndefined();
      expect(build?.env).toBeUndefined();
      expect(() => envArgs(build)).not.toThrow();
      expect(envArgs(serve)).toEqual(
        expect.arrayContaining(['SWARMLOOP_SEED=1', 'SWARMLOOP_NOW=2026-01-01T12:00:00.000Z', 'TZ=UTC']),
      );
    });

    it('fails with the output of a failed build, and never starts the app', async () => {
      const { deps, network, launches, sandbox } = setup({ build: { output: 'Module not found', code: 1 } });
      const use = jest.fn();
      const outcome = await serveOn(network, deps, use);
      expect(outcome.ok).toBe(false);
      expect(outcome.ok ? '' : outcome.log).toContain('exit 1');
      expect(outcome.ok ? '' : outcome.log).toContain('Module not found');
      expect(shellOf(launches)).toEqual([BUILD]);
      expect(use).not.toHaveBeenCalled();
      expect(sandbox.kill).not.toHaveBeenCalled();
    });

    it('reports a build that a person stops while it runs as stopped, with no out-of-memory line', async () => {
      const { deps, network, launches } = setup({
        build: { output: 'building', code: 137, takesMs: 30_000, memoryCapBytes: 6 * 1024 ** 3, stopped: true },
      });
      const use = jest.fn();
      const outcome = await serveOn(network, deps, use);
      expect(outcome.ok).toBe(false);
      const log = outcome.ok ? '' : outcome.log;
      expect(log).toContain('exit 137');
      expect(log).not.toContain('out of memory');
      expect(shellOf(launches)).toEqual([BUILD]);
      expect(use).not.toHaveBeenCalled();
    });

    it('reports a build that the memory cap kills as out of memory, and never starts the app', async () => {
      const { deps, network, launches } = setup({
        build: { output: 'building', code: 137, takesMs: 30_000, memoryCapBytes: 6 * 1024 ** 3 },
      });
      const use = jest.fn();
      const outcome = await serveOn(network, deps, use);
      expect(outcome.ok).toBe(false);
      expect(outcome.ok ? '' : outcome.log).toContain('after it ran out of memory');
      expect(shellOf(launches)).toEqual([BUILD]);
      expect(use).not.toHaveBeenCalled();
    });

    it('after a long build, a start that never answers fails after the start wait, as today', async () => {
      const { deps, network } = setup({
        failures: Infinity,
        build: { output: 'built', code: 0, takesMs: 120_000 },
      });
      const outcome = await serveOn(network, deps, () => Promise.resolve());
      expect(outcome.ok).toBe(false);
      const log = outcome.ok ? '' : outcome.log;
      expect(log).toContain('did not answer within 90 s');
      expect(log).toContain('asked 31 times');
    });
  });

  it('kills the container and waits for it to end after a call that works', async () => {
    const { deps, network, events } = setup();
    await serveOn(network, deps, () => {
      events.push('use');
      return Promise.resolve();
    });
    expect(events).toEqual(['use', 'kill', 'closed']);
  });

  it('kills the container and waits for it to end when the call fails, and rethrows', async () => {
    const { deps, network, events } = setup();
    await expect(serveOn(network, deps, () => Promise.reject(new Error('renderer down')))).rejects.toThrow(
      'renderer down',
    );
    expect(events).toEqual(['kill', 'closed']);
  });

  it('runs a command in the container with its environment and keeps its output in the log file', async () => {
    const { deps, network, calls, root } = setup();
    const seen: { code: number; tail: string; log: string }[] = [];
    await serveOn(network, deps, async (served) => {
      const done = await served.exec('echo hi', { SWARMLOOP_SESSION_FILE: '/tmp/session.json' });
      seen.push({ code: done.exitCode, tail: done.tail, log: served.log() });
    });
    expect(calls).toContainEqual([
      'exec',
      '--env',
      'SWARMLOOP_SESSION_FILE=/tmp/session.json',
      NAME,
      'sh',
      '-c',
      'echo hi',
    ]);
    expect(seen[0]).toMatchObject({ code: 0, tail: 'line one\nline two' });
    expect(seen[0]?.log).toContain('$ echo hi');
    const file = join(root, 'data', 'runs', 'r1', 'logs', 'checks-screens-1-log.txt');
    expect(readFileSync(file, 'utf8')).toContain('$ npm run serve');
    expect(readFileSync(file, 'utf8')).toContain('line two');
  });

  it('gives the exit code of a command that fails', async () => {
    const { deps, network } = setup();
    let code = 0;
    await serveOn(network, deps, async (served) => {
      code = (await served.exec('bad', {})).exitCode;
    });
    expect(code).toBe(4);
  });

  it('reads the session file the container wrote into its /tmp', async () => {
    const { deps, network } = setup();
    let path = '';
    await serveOn(network, deps, (served) => {
      path = served.session.containerPath;
      return Promise.resolve();
    });
    expect(path).toBe('/tmp/session.json');
  });

  describe('when docker fails to start the container', () => {
    const outage = new SwarmloopError('docker is not running', { code: ERROR_CODES.DOCKER_UNAVAILABLE });

    it.each([
      ['a rejected spawn', { spawnFails: new Error('no daemon') }],
      ['a child error', { childError: new Error('spawn docker ENOENT'), failures: Infinity }],
    ])('throws the docker outage for %s when docker does not answer', async (_name, options) => {
      const { deps, network } = setup({ ...options, dockerDown: outage });
      await expect(serveOn(network, deps, () => Promise.resolve())).rejects.toMatchObject({
        code: ERROR_CODES.DOCKER_UNAVAILABLE,
      });
    });

    it.each<[string, ServingOptions]>([
      ['a rejected spawn', { spawnFails: new Error('no daemon') }],
      ['a child error', { childError: new Error('spawn docker ENOENT'), failures: Infinity }],
    ])('throws a plain error naming the command for %s when docker answers', async (_name, options) => {
      const { deps, network, events } = setup(options);
      const error: unknown = await serveOn(network, deps, () => Promise.resolve()).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SwarmloopError);
      expect((error as SwarmloopError).code).not.toBe(ERROR_CODES.DOCKER_UNAVAILABLE);
      expect((error as SwarmloopError).message).toContain('docker run node:22 failed');
      if (options.childError) {
        expect(events).toContain('closed');
      }
    });
  });

  it('still awaits the container and ends the log when docker kill fails, and the log names the failed kill', async () => {
    const { deps, network, events, root } = setup({ killFails: new Error('no such container') });
    await serveOn(network, deps, () => Promise.resolve());
    expect(events).toEqual(['kill', 'closed']);
    const file = join(root, 'data', 'runs', 'r1', 'logs', 'checks-screens-1-log.txt');
    expect(readFileSync(file, 'utf8')).toContain(`docker kill ${NAME} failed: no such container`);
  });

  describe('a halt of the run', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('ends the screens build with the halt reason, removes its container and never starts the app', async () => {
      const { deps, network, sandbox, buildStarted, launches } = setup({
        build: { output: 'building', code: 0, hangs: true },
      });
      const halt = new AbortController();
      const reason = new Error('halted');
      const use = jest.fn();
      const pending = serveOn(network, { ...deps, signal: halt.signal }, use);
      await buildStarted;
      const { value } = await settleAfterHalt(halt, reason, pending);
      expect(value).toBe(reason);
      expect(use).not.toHaveBeenCalled();
      expect(sandbox.remove).toHaveBeenCalledWith('swarmloop-r1-checks-0');
      expect(launches.map((launch) => launch.project?.shell)).toEqual([BUILD]);
    });

    it('ends a wait for an app that never answers with the halt reason, and kills the serve container', async () => {
      const { deps, network, sandbox } = setup({ failures: Infinity });
      let waiting = () => undefined as void;
      const pausing = new Promise<void>((resolve) => {
        waiting = resolve;
      });
      const halt = new AbortController();
      const reason = new Error('halted');
      const use = jest.fn();
      const pause = (ms: number, signal?: AbortSignal) => {
        waiting();
        return delay(ms, signal);
      };
      const pending = serveOn(network, { ...deps, signal: halt.signal, pause }, use);
      await pausing;
      const { value } = await settleAfterHalt(halt, reason, pending);
      expect(value).toBe(reason);
      expect(use).not.toHaveBeenCalled();
      expect(sandbox.kill).toHaveBeenCalledWith(NAME);
    });
  });
});
