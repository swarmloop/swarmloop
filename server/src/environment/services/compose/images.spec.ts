import type { ServicePlan } from '../../../sandbox/launch/service-args';
import { resolveProjectImage, SourceUnreadable } from '../../image/project-image';
import { ServicesFailed } from '../failed';
import { serviceImage } from './images';

jest.mock('../../image/project-image', () => ({
  ...jest.requireActual('../../image/project-image'),
  resolveProjectImage: jest.fn(),
}));

const repo = { path: '/work/checkouts/legacy', commit: 'c'.repeat(40) };
const COMPOSE = 'docker-compose.yml';
/** The first line of a services failure read from the repository under test, at its commit. */
const originOf = (path: string) => `repository legacy, commit ${repo.commit}, path ${path}`;
const bare: Omit<ServicePlan, 'name' | 'source'> = {
  environment: {},
  dependsOn: [],
  repoMounts: [],
  namedVolumes: [],
  ready: { kind: 'running' },
};
const imageService: ServicePlan = { ...bare, name: 'db', source: { image: 'postgres:16' } };
const buildService: ServicePlan = {
  ...bare,
  name: 'app',
  source: { build: { context: { path: 'docker/app' }, dockerfile: 'docker/app/Dockerfile' } },
};

/** A build whose `use` names the billing checkout at its commit, as compose's `use` entry does. */
const pinned: ServicePlan = {
  ...buildService,
  source: {
    build: {
      context: { path: '.' },
      dockerfile: 'Dockerfile',
      repository: 'billing',
      commit: 'd'.repeat(40),
    },
  },
};

function setup(
  options: {
    local?: boolean;
    pullFails?: boolean;
    buildFails?: boolean;
    checkout?: string | null;
    repos?: string[];
    /** The platform of the local image, as `docker image inspect --format` prints it. */
    platform?: string;
    /** The environment of the image, as its `Config.Env` list. */
    env?: string[];
    envFails?: boolean;
  } = {},
) {
  const calls: string[][] = [];
  const docker = jest.fn((args: string[]) => {
    calls.push(args);
    if (args[0] === 'image' && options.local === false) return Promise.reject(new Error('no such image'));
    if (args.includes('{{json .Config.Env}}')) {
      return options.envFails
        ? Promise.reject(new Error('inspect broke'))
        : Promise.resolve(JSON.stringify(options.env ?? []));
    }
    if (args[0] === 'image' && args.includes('--format')) return Promise.resolve(options.platform ?? '');
    if (args[0] === 'pull' && options.pullFails) return Promise.reject(new Error('pull access denied'));
    return Promise.resolve('');
  });
  const pathOf = jest.fn((name: string) =>
    Promise.resolve(options.checkout === undefined ? `/work/checkouts/${name}` : options.checkout),
  );
  const repositories = jest.fn(() => Promise.resolve(options.repos ?? ['legacy', 'billing']));
  jest.mocked(resolveProjectImage).mockReset();
  jest
    .mocked(resolveProjectImage)
    .mockImplementation(() =>
      options.buildFails
        ? Promise.reject(new Error('image build from Dockerfile failed: boom'))
        : Promise.resolve('built:1'),
    );
  const keep = (_what: string, text: string) => Promise.resolve(text);
  return { deps: { docker, keep, pathOf, repositories }, calls };
}

describe('serviceImage', () => {
  it('uses an image that docker has and does not pull it', async () => {
    const { deps, calls } = setup();
    expect(await serviceImage(deps, imageService, repo, COMPOSE)).toBe('postgres:16');
    expect(calls).toEqual([['image', 'inspect', 'postgres:16']]);
  });

  it('pulls an image that docker does not have, once', async () => {
    const { deps, calls } = setup({ local: false });
    expect(await serviceImage(deps, imageService, repo, COMPOSE)).toBe('postgres:16');
    expect(calls.filter((call) => call[0] === 'pull')).toEqual([['pull', 'postgres:16']]);
  });

  it('pulls an image with the platform of the service when docker does not have it for that platform', async () => {
    const service: ServicePlan = { ...imageService, platform: 'linux/amd64' };
    const missing = setup({ local: false });
    await serviceImage(missing.deps, service, repo, COMPOSE);
    expect(missing.calls.filter((call) => call[0] === 'pull')).toEqual([
      ['pull', '--platform', 'linux/amd64', 'postgres:16'],
    ]);
    const other = setup({ platform: 'linux/arm64' });
    await serviceImage(other.deps, service, repo, COMPOSE);
    expect(other.calls.filter((call) => call[0] === 'pull')).toEqual([
      ['pull', '--platform', 'linux/amd64', 'postgres:16'],
    ]);
  });

  it.each([
    ['the same platform', 'linux/amd64'],
    ['the same platform with an x86_64 name', 'linux/x86_64'],
    ['the same arm64 platform with its v8 variant', 'linux/arm64/v8'],
  ])('does not pull an image of %s', async (_name, local) => {
    const service: ServicePlan = {
      ...imageService,
      platform: local.startsWith('linux/arm64') ? 'linux/arm64' : 'linux/amd64',
    };
    const { deps, calls } = setup({ platform: local });
    await serviceImage(deps, service, repo, COMPOSE);
    expect(calls.filter((call) => call[0] === 'pull')).toEqual([]);
  });

  it('builds a service of the tree under test at its commit, with a project name of its own', async () => {
    const { deps } = setup();
    expect(await serviceImage(deps, buildService, repo, COMPOSE)).toBe('built:1');
    expect(resolveProjectImage).toHaveBeenCalledWith(
      deps.docker,
      repo.path,
      'legacy-app',
      { dockerfile: 'docker/app/Dockerfile', context: 'docker/app', repository: 'legacy' },
      repo.commit,
      expect.any(Function),
      undefined,
      undefined,
    );
  });

  it('gives the build the halt of the run, so an abort ends it and no build starts after it', async () => {
    const { deps } = setup();
    const halt = new AbortController();
    await serviceImage({ ...deps, signal: halt.signal }, buildService, repo, COMPOSE);
    expect(resolveProjectImage).toHaveBeenCalledWith(
      deps.docker,
      repo.path,
      'legacy-app',
      expect.anything(),
      repo.commit,
      expect.any(Function),
      undefined,
      halt.signal,
    );
  });

  it('builds the Dockerfile of the holding repository, and gives the checkout of a use repository as a named context at its commit', async () => {
    const { deps } = setup();
    await serviceImage(deps, pinned, repo, COMPOSE);
    expect(deps.pathOf).toHaveBeenCalledWith('billing');
    expect(resolveProjectImage).toHaveBeenCalledWith(
      deps.docker,
      repo.path,
      'legacy-app',
      { dockerfile: 'Dockerfile', context: '.', repository: 'legacy' },
      repo.commit,
      expect.any(Function),
      {
        contexts: {
          billing: { repoPath: '/work/checkouts/billing', path: '.', ref: 'd'.repeat(40), repository: 'billing' },
        },
        commit: 'd'.repeat(40),
      },
      undefined,
    );
  });

  it('replaces the context named by the pinned repository and keeps the other named contexts', async () => {
    const { deps } = setup();
    const plan: ServicePlan = {
      ...buildService,
      source: {
        build: {
          context: { path: '.' },
          dockerfile: 'Dockerfile',
          contexts: { shared: { path: 'shared' }, lib: { address: `https://example.com/l.git#${'e'.repeat(40)}` } },
          repository: 'billing',
          commit: 'd'.repeat(40),
        },
      },
    };
    await serviceImage(deps, plan, repo, COMPOSE);
    expect(jest.mocked(resolveProjectImage).mock.calls[0]?.[6]).toEqual({
      contexts: {
        shared: { repoPath: repo.path, path: 'shared', ref: repo.commit, repository: 'legacy' },
        lib: `https://example.com/l.git#${'e'.repeat(40)}`,
        billing: { repoPath: '/work/checkouts/billing', path: '.', ref: 'd'.repeat(40), repository: 'billing' },
      },
      commit: 'd'.repeat(40),
    });
  });

  it('passes the arguments, the target, the platform and a git address main context to the build', async () => {
    const { deps } = setup();
    const address = `https://example.com/app.git#${'f'.repeat(40)}`;
    const plan: ServicePlan = {
      ...buildService,
      platform: 'linux/amd64',
      source: { build: { context: { address }, dockerfile: 'Dockerfile', args: { A: '1' }, target: 'prod' } },
    };
    await serviceImage(deps, plan, repo, COMPOSE);
    expect(jest.mocked(resolveProjectImage).mock.calls[0]?.[6]).toEqual({
      args: { A: '1' },
      target: 'prod',
      platform: 'linux/amd64',
      address,
    });
  });

  it('looks no checkout up for a repository that is not one of the run', async () => {
    const { deps } = setup({ repos: ['legacy'] });
    await serviceImage(deps, pinned, repo, COMPOSE).catch(() => undefined);
    expect(deps.pathOf).not.toHaveBeenCalled();
    expect(resolveProjectImage).not.toHaveBeenCalled();
  });

  const pinnedAt = `repository billing, commit ${'d'.repeat(40)}, path .`;
  it.each([
    [
      'a missing checkout',
      pinned,
      { checkout: null },
      'the repository billing is not a checkout of this server',
      pinnedAt,
    ],
    [
      'a repository that is not one of the run',
      pinned,
      { repos: ['legacy'] },
      'the repository billing is not one of the repositories of this run',
      pinnedAt,
    ],
    ['a failed pull', imageService, { local: false, pullFails: true }, 'pull access denied', originOf(COMPOSE)],
    [
      'a failed build',
      buildService,
      { buildFails: true },
      'image build from Dockerfile failed: boom',
      originOf('docker/app/Dockerfile'),
    ],
  ])(
    'fails with %s as did not build, named once with its origin and the output',
    async (_name, plan, options, output, origin) => {
      const { deps } = setup(options);
      const error: unknown = await serviceImage(deps, plan, repo, COMPOSE).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ServicesFailed);
      expect((error as ServicesFailed).service).toBe(plan.name);
      expect((error as Error).message).toBe(`${origin}\nservice ${plan.name} did not build:\n${output}`);
    },
  );

  it('names the pinned repository and commit when git cannot read the pinned commit', async () => {
    const { deps } = setup();
    jest
      .mocked(resolveProjectImage)
      .mockRejectedValueOnce(
        new SourceUnreadable(`. is not committed in billing at ${'d'.repeat(40)}`, 'billing', 'd'.repeat(40), '.'),
      );
    const error: unknown = await serviceImage(deps, pinned, repo, COMPOSE).catch((caught: unknown) => caught);
    expect((error as Error).message).toBe(
      `${pinnedAt}\nservice app did not build:\n. is not committed in billing at ${'d'.repeat(40)}`,
    );
  });

  describe('a service with clock', () => {
    const clockService: ServicePlan = { ...imageService, clock: true };
    const refusal =
      "service db: `clock` needs LD_PRELOAD, so the service's Dockerfile installs the faketime package of its own distribution and preloads it";
    const envInspects = (calls: string[][]) => calls.filter((call) => call.includes('{{json .Config.Env}}'));

    it('is refused with the reason when neither compose nor the image sets LD_PRELOAD', async () => {
      const { deps } = setup({ env: ['PATH=/usr/bin'] });
      const error: unknown = await serviceImage(deps, clockService, repo, COMPOSE).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ServicesFailed);
      expect((error as Error).message).toBe(`${originOf(COMPOSE)}\n${refusal}`);
    });

    it('is refused when compose sets LD_PRELOAD empty, even when the image sets it', async () => {
      const { deps, calls } = setup({ env: ['LD_PRELOAD=/usr/lib/faketime/libfaketime.so.1'] });
      const service: ServicePlan = { ...clockService, environment: { LD_PRELOAD: '' } };
      await expect(serviceImage(deps, service, repo, COMPOSE)).rejects.toThrow(refusal);
      expect(envInspects(calls)).toEqual([]);
    });

    it('is accepted with compose LD_PRELOAD and no inspect of the image', async () => {
      const { deps, calls } = setup();
      const service: ServicePlan = { ...clockService, environment: { LD_PRELOAD: '/usr/lib/libfaketime.so.1' } };
      expect(await serviceImage(deps, service, repo, COMPOSE)).toBe('postgres:16');
      expect(envInspects(calls)).toEqual([]);
    });

    it('is accepted with the LD_PRELOAD its image sets, after one inspect', async () => {
      const { deps, calls } = setup({ env: ['PATH=/usr/bin', 'LD_PRELOAD=/usr/lib/faketime/libfaketime.so.1'] });
      expect(await serviceImage(deps, clockService, repo, COMPOSE)).toBe('postgres:16');
      expect(envInspects(calls)).toEqual([['image', 'inspect', '--format', '{{json .Config.Env}}', 'postgres:16']]);
    });

    it("is refused by name with docker's reason when the image cannot be inspected", async () => {
      const { deps } = setup({ envFails: true });
      await expect(serviceImage(deps, clockService, repo, COMPOSE)).rejects.toThrow(
        new ServicesFailed('service db: its image could not be inspected for LD_PRELOAD:\ninspect broke', 'db', {
          repository: 'legacy',
          commit: repo.commit,
          path: COMPOSE,
        }),
      );
    });

    it('is not inspected for LD_PRELOAD when it takes no clock', async () => {
      const { deps, calls } = setup();
      await serviceImage(deps, imageService, repo, COMPOSE);
      expect(envInspects(calls)).toEqual([]);
    });
  });
});
