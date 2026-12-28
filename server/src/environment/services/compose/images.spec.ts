import type { ServicePlan } from '../../../sandbox/launch/service-args';
import { resolveProjectImage } from '../../image/project-image';
import { ServicesFailed } from '../failed';
import { serviceImage } from './images';

jest.mock('../../image/project-image', () => ({ resolveProjectImage: jest.fn() }));

const repo = { path: '/work/checkouts/legacy', commit: 'c'.repeat(40) };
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
  source: { build: { context: 'docker/app', dockerfile: 'docker/app/Dockerfile' } },
};

const pinned: ServicePlan = {
  ...buildService,
  source: { build: { context: '.', dockerfile: 'Dockerfile', repository: 'billing', commit: 'd'.repeat(40) } },
};

function setup(
  options: {
    local?: boolean;
    pullFails?: boolean;
    buildFails?: boolean;
    checkout?: string | null;
    repos?: string[];
  } = {},
) {
  const calls: string[][] = [];
  const docker = jest.fn((args: string[]) => {
    calls.push(args);
    if (args[0] === 'image' && options.local === false) return Promise.reject(new Error('no such image'));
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
  return { deps: { docker, pathOf, repositories }, calls };
}

describe('serviceImage', () => {
  it('uses an image that docker has and does not pull it', async () => {
    const { deps, calls } = setup();
    expect(await serviceImage(deps, imageService, repo)).toBe('postgres:16');
    expect(calls).toEqual([['image', 'inspect', 'postgres:16']]);
  });

  it('pulls an image that docker does not have, once', async () => {
    const { deps, calls } = setup({ local: false });
    expect(await serviceImage(deps, imageService, repo)).toBe('postgres:16');
    expect(calls.filter((call) => call[0] === 'pull')).toEqual([['pull', 'postgres:16']]);
  });

  it('builds a service of the tree under test at its commit, with a project name of its own', async () => {
    const { deps } = setup();
    expect(await serviceImage(deps, buildService, repo)).toBe('built:1');
    expect(resolveProjectImage).toHaveBeenCalledWith(
      deps.docker,
      repo.path,
      'legacy-app',
      { dockerfile: 'docker/app/Dockerfile', context: 'docker/app' },
      repo.commit,
    );
  });

  it('builds a service of a `use` repository in its checkout at its commit', async () => {
    const { deps } = setup();
    await serviceImage(deps, pinned, repo);
    expect(deps.pathOf).toHaveBeenCalledWith('billing');
    expect(resolveProjectImage).toHaveBeenCalledWith(
      deps.docker,
      '/work/checkouts/billing',
      'billing-app',
      { dockerfile: 'Dockerfile', context: '.' },
      'd'.repeat(40),
    );
  });

  it('looks no checkout up for a repository that is not one of the run', async () => {
    const { deps } = setup({ repos: ['legacy'] });
    await serviceImage(deps, pinned, repo).catch(() => undefined);
    expect(deps.pathOf).not.toHaveBeenCalled();
    expect(resolveProjectImage).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing checkout', pinned, { checkout: null }, 'the repository billing is not a checkout of this server'],
    [
      'a repository that is not one of the run',
      pinned,
      { repos: ['legacy'] },
      'the repository billing is not one of the repositories of this run',
    ],
    ['a failed pull', imageService, { local: false, pullFails: true }, 'pull access denied'],
    ['a failed build', buildService, { buildFails: true }, 'image build from Dockerfile failed: boom'],
  ])('fails with %s as did not build, with the output', async (_name, plan, options, output) => {
    const { deps } = setup(options);
    const error: unknown = await serviceImage(deps, plan, repo).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServicesFailed);
    expect((error as Error).message).toBe(`service ${plan.name} did not build:\n${output}`);
  });
});
