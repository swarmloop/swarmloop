import { readFileSync } from 'fs';
import { basename } from 'path';
import { ENVIRONMENT_BUILD, type EnvironmentBuildFailure } from '../../contract/states/environment-build';
import { commitFiles, writeFiles } from '../../git/repo.spec-helpers';
import type { RunEntity } from '../../history/entities';
import { StepStopped } from '../../agent/run/step-stopped';
import { haltReason } from '../../core/errors/halted-runs';
import { ImageBuildFailed } from '../image/project-image';
import { settleAfterHalt } from '../../testing/halt-clock.spec-helpers';
import { manifest, setup } from './environments.spec-helpers';
import { EnvironmentDoesNotBuild } from './preparation';

const DOCKERFILE = '.swarmloop/Dockerfile';
const dockerfile = (text: string) => ({ [DOCKERFILE]: `FROM node:22\n${text}\n` });

/** A repository whose committed Dockerfile does not build: the fake docker refuses a build of a file that says `RUN false`. */
function brokenBase(origin?: string) {
  const made = setup({
    origin,
    writes: true,
    fresh: true,
    config: { ...manifest, image: undefined, dockerfile: DOCKERFILE, hosts: { agent: ['pub.dev'] } },
    files: dockerfile('RUN false'),
  });
  const docker = made.run.getMockImplementation() as (args: string[]) => Promise<string>;
  made.run.mockImplementation((args) =>
    args[0] === 'buildx' && readFileSync(args[args.indexOf('-f') + 1] ?? '', 'utf8').includes('RUN false')
      ? Promise.reject(new Error('step 2 failed'))
      : docker(args),
  );
  const documentOf = (kind: string) => made.stored.filter((item) => item.kind === kind).at(-1)?.body;
  return { ...made, documentOf };
}

describe('the agent of a run on an environment that does not build', () => {
  it('works with no image when its plan names an environment file, with the base record kept for its checks', async () => {
    const { service, input, spawned, documentOf } = brokenBase();
    const prepared = await service.prepare({ ...input, files: ['src/a.ts', DOCKERFILE] });
    expect(prepared?.launch).toBeUndefined();
    expect(prepared?.record.config).toMatchObject({
      setup: 'npm ci',
      hosts: { agent: ['pub.dev'] },
      checks: ['npm test'],
    });
    expect(spawned).toEqual([]);
    expect(documentOf(ENVIRONMENT_BUILD)).toBeUndefined();
  });

  it('names the host of the stored origin to the agent, and no host when the checkout has none', async () => {
    const stored = brokenBase('git@git.corp.example:team/app.git');
    const withOrigin = await stored.service.prepare({ ...stored.input, files: [DOCKERFILE] });
    expect(withOrigin?.origins).toEqual(['git.corp.example']);
    const bare = brokenBase();
    const without = await bare.service.prepare({ ...bare.input, files: [DOCKERFILE] });
    expect(without?.origins).toEqual([]);
  });

  it('waits for the repository environment, and says which file broke it, when its plan changes no environment file', async () => {
    const { service, input, spawned, documentOf } = brokenBase();
    const failure = await service.prepare({ ...input, files: ['src/a.ts'] }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EnvironmentDoesNotBuild);
    expect((failure as Error).message).toBe(
      `waits for the environment of ${basename(input.mounts[0].hostPath)} to build: ${DOCKERFILE} does not build on its base`,
    );
    const stored = JSON.parse(documentOf(ENVIRONMENT_BUILD) ?? 'null') as EnvironmentBuildFailure;
    expect(stored).toMatchObject({ repository: basename(input.mounts[0].hostPath), file: DOCKERFILE });
    expect(stored.content).toMatch(/^[0-9a-f]{12}$/);
    expect(stored.output).toContain('step 2 failed');
    expect(spawned).toEqual([]);
  });

  it.each([[['src/a.ts']], [[DOCKERFILE]]])(
    'waits for docker, not for the environment, when a build fails while docker does not answer (plan %j)',
    async (files) => {
      const { service, input, run, documentOf } = brokenBase();
      const answering = run.getMockImplementation() as (args: string[]) => Promise<string>;
      run.mockImplementation((args) =>
        args[0] === 'info' ? Promise.reject(new Error('Cannot connect to the Docker daemon')) : answering(args),
      );
      const failure = await service.prepare({ ...input, files }).catch((error: unknown) => error);
      expect(failure).not.toBeInstanceOf(EnvironmentDoesNotBuild);
      expect(failure).toMatchObject({ code: 'DOCKER_UNAVAILABLE', message: 'docker is not running' });
      expect(documentOf(ENVIRONMENT_BUILD)).toBeUndefined();
    },
  );

  it('waits when its plan names no file at all', async () => {
    const { service, input } = brokenBase();
    await expect(service.prepare(input)).rejects.toBeInstanceOf(EnvironmentDoesNotBuild);
  });

  it('lets the checks build the head image of the fix and run the setup of the base in it', async () => {
    const { service, input, spawned, run } = brokenBase();
    const fixing = { ...input, files: [DOCKERFILE] };
    expect((await service.prepare(fixing))?.launch).toBeUndefined();
    writeFiles(input.mounts[0].hostPath, dockerfile('RUN true'));
    await service.check(fixing);
    const buildArgs = run.mock.calls.filter(([args]) => args[0] === 'buildx').at(-1)?.[0] ?? [];
    const built = buildArgs[buildArgs.indexOf('-t') + 1];
    expect(spawned.map((launch) => launch.project?.shell)).toEqual(['npm ci', 'npm test']);
    expect(spawned.map((launch) => launch.project?.image)).toEqual([built, built]);
  });

  it('builds the environment of a checkout at a ref on its own: it rejects for a Dockerfile that does not build and resolves once a commit fixes it', async () => {
    const { service, input } = brokenBase();
    const { hostPath } = input.mounts[0];
    await expect(service.buildAt(basename(hostPath), hostPath, 'HEAD')).rejects.toBeInstanceOf(ImageBuildFailed);
    commitFiles(hostPath, dockerfile('RUN true'));
    await expect(service.buildAt(basename(hostPath), hostPath, 'HEAD')).resolves.toBeUndefined();
  });

  it('gives the agent the image of a base that builds, whatever its plan names', async () => {
    const { service, input } = setup({ writes: true });
    const prepared = await service.prepare({ ...input, files: [DOCKERFILE] });
    expect(prepared?.launch?.image).toBe(manifest.image);
  });
});

describe('the kept needs of a setup', () => {
  it('loads the setup keys of the run repositories once, before the setup starts, and again for none that is done', async () => {
    const calls: { keys: unknown[]; spawned: number }[] = [];
    const made = setup({
      writes: true,
      keptNeeds: {
        load: (keys) => {
          calls.push({ keys: [...keys], spawned: made.spawned.length });
          return Promise.resolve();
        },
        need: () => ({ memoryBytes: 1, cpus: 1 }),
      },
    });
    const repo = basename(made.input.mounts[0].hostPath);
    const input = { ...made.input, run: { projects: `other\n${repo}\n` } as RunEntity };

    await made.service.prepare(input);

    const key = (repository: string) => ({ repository, kind: 'setup', name: 'setup' });
    expect(calls).toEqual([{ keys: [key('other'), key(repo)], spawned: 0 }]);

    await made.service.prepare(input);
    expect(calls).toHaveLength(1);
  });
});

/** A docker call that hangs until its signal aborts, then rejects with the signal's reason, as the real docker call does. */
function hangUntil(signal: AbortSignal | undefined): Promise<string> {
  return new Promise<string>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(haltReason(signal)), { once: true });
  });
}

/** A promise the test resolves at the point it waits for: the docker call that hangs has started. */
function reachedPoint(): { promise: Promise<void>; reached: () => void } {
  let reached: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    reached = () => resolve();
  });
  return { promise, reached };
}

/** The probe runs: each one is a run whose script ends with the certificate check. */
function probeRuns(run: { mock: { calls: unknown[][] } }): number {
  return run.mock.calls.filter(([args]) => {
    const list = args as string[];
    return list[0] === 'run' && (list.at(-1) ?? '').includes('certs=');
  }).length;
}

describe('a halt during the image, probe, CLI copy, setup and Docker check of a run', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }));
  afterEach(() => jest.useRealTimers());

  it('ends a halt during the pull with the halt reason, and starts no build', async () => {
    const halt = new AbortController();
    const pulling = reachedPoint();
    const made = setup({
      signal: () => halt.signal,
      fresh: true,
      dockerAnswer: (args, signal) => {
        if (args[0] !== 'pull') return undefined;
        pulling.reached();
        return hangUntil(signal);
      },
    });
    const reason = new StepStopped();
    const pending = made.service.prepare(made.input);
    await pulling.promise;
    expect(await settleAfterHalt(halt, reason, pending)).toEqual({ value: reason });
    expect(made.run.mock.calls.some(([args]) => args[0] === 'buildx')).toBe(false);
  });

  it('ends a halt during the image build with the halt reason, never as a failed build', async () => {
    const halt = new AbortController();
    const building = reachedPoint();
    const made = setup({
      signal: () => halt.signal,
      writes: true,
      fresh: true,
      config: { ...manifest, image: undefined, dockerfile: DOCKERFILE },
      files: dockerfile('RUN true'),
      dockerAnswer: (args, signal) => {
        if (args[0] !== 'buildx') return undefined;
        building.reached();
        return hangUntil(signal);
      },
    });
    const reason = new StepStopped();
    const pending = made.service.prepare(made.input);
    await building.promise;
    expect(await settleAfterHalt(halt, reason, pending)).toEqual({ value: reason });
  });

  it('ends a halt during the probe with the halt reason, and removes the probe container once the shared probe ends', async () => {
    const halt = new AbortController();
    const probing = reachedPoint();
    const removing = reachedPoint();
    let finishProbe: (out: string) => void = () => undefined;
    const probe = new Promise<string>((resolve) => {
      finishProbe = resolve;
    });
    const made = setup({
      signal: () => halt.signal,
      dockerAnswer: (args) => {
        if (args[0] === 'rm') {
          removing.reached();
          return undefined;
        }
        if (args[0] !== 'run' || !(args.at(-1) ?? '').includes('certs=')) return undefined;
        probing.reached();
        return probe;
      },
    });
    const reason = new StepStopped();
    const pending = made.service.prepare(made.input);
    await probing.promise;
    expect(await settleAfterHalt(halt, reason, pending)).toEqual({ value: reason });
    finishProbe('certs=no\nv1\n');
    await removing.promise;
    const removal = made.run.mock.calls.find(([args]) => args[0] === 'rm')?.[0];
    expect(removal).toEqual(['rm', '-f', expect.stringMatching(/^swarmloop-probe-/)]);
  });

  it('ends a halt during the CLI copy with the halt reason, and a later run reuses the copy that ends', async () => {
    let halt = new AbortController();
    const copying = reachedPoint();
    let finishCopy: () => void = () => undefined;
    const copy = new Promise<string>((resolve) => {
      finishCopy = () => resolve('');
    });
    const made = setup({
      signal: () => halt.signal,
      dockerAnswer: (args) => {
        if (!args.some((arg) => arg.endsWith('dst=/out'))) return undefined;
        copying.reached();
        return copy;
      },
    });
    const reason = new StepStopped();
    const pending = made.service.prepare(made.input);
    await copying.promise;
    expect(await settleAfterHalt(halt, reason, pending)).toEqual({ value: reason });
    finishCopy();
    // The run's next start has a signal of its own: the halt is cleared once its drive has left.
    halt = new AbortController();
    await made.service.prepare(made.input);
    const copies = made.run.mock.calls.filter(([args]) => args.includes('{{.Id}}'));
    expect(copies).toHaveLength(1);
  });

  it('ends a halt during the Docker check after a failed build with the halt reason, never Docker unavailable', async () => {
    const halt = new AbortController();
    const checking = reachedPoint();
    const made = setup({
      signal: () => halt.signal,
      writes: true,
      fresh: true,
      config: { ...manifest, image: undefined, dockerfile: DOCKERFILE },
      files: dockerfile('RUN false'),
    });
    const answering = made.run.getMockImplementation() as (args: string[]) => Promise<string>;
    made.run.mockImplementation((args: string[], _timeoutMs?: number, signal?: AbortSignal) => {
      if (args[0] === 'buildx') return Promise.reject(new Error('step 2 failed'));
      if (args[0] === 'info') {
        checking.reached();
        return hangUntil(signal);
      }
      return answering(args);
    });
    const reason = new StepStopped();
    const pending = made.service.prepare(made.input);
    await checking.promise;
    expect(await settleAfterHalt(halt, reason, pending)).toEqual({ value: reason });
  });

  it('ends a halt during the setup with the halt reason: the container is removed, no record is stored and no setup failure is thrown', async () => {
    const halt = new AbortController();
    const starting = reachedPoint();
    const made = setup({
      signal: () => halt.signal,
      writes: true,
      hangContainers: true,
      onHang: () => starting.reached(),
    });
    const reason = new StepStopped();
    const pending = made.service.prepare(made.input);
    await starting.promise;
    expect(await settleAfterHalt(halt, reason, pending)).toEqual({ value: reason });
    expect(made.sandbox.remove).toHaveBeenCalledWith('swarmloop-r1-implement');
    expect(made.records().filter((record) => record.setup !== undefined)).toEqual([]);
  });

  it('refuses a probe that fails and tries it again, and runs a good probe once over two preparations', async () => {
    const failing = setup({ probe: new Error("env: can't execute 'bash': No such file or directory") });
    await expect(failing.service.prepare(failing.input)).rejects.toThrow(/does not start/);
    await expect(failing.service.prepare(failing.input)).rejects.toThrow(/does not start/);
    expect(probeRuns(failing.run)).toBe(2);
    const good = setup({});
    await good.service.prepare(good.input);
    await good.service.prepare(good.input);
    expect(probeRuns(good.run)).toBe(1);
  });
});
