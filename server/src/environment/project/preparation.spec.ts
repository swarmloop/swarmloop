import { readFileSync } from 'fs';
import { basename } from 'path';
import { ENVIRONMENT_BUILD, type EnvironmentBuildFailure } from '../../contract/states/environment-build';
import { commitFiles, writeFiles } from '../../git/repo.spec-helpers';
import type { RunEntity } from '../../history/entities';
import { ImageBuildFailed } from '../image/project-image';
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
