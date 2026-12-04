import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { testEnv } from '../../config/env/env.spec-helpers';
import type { RemoteRepository, RepositoryOwner } from '../../contract/api';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { FetchFailed, HostUnavailable } from '../../core/errors/swarmloop-error';
import * as gitModule from '../../git/git';
import type { CodeHost } from '../../integrations/code-host/code-host';
import type { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import type { RunHosts } from '../../integrations/code-host/run-hosts';
import { git } from '../../testing/git-fixture';
import { RemoteRepositories } from './remote-repositories.service';

const TOKEN = 'super-secret-token';

function sh(cwd: string, ...args: string[]): void {
  git(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
}

/** A fake host. Its repositories are bare repositories on disk, so a clone reads a real one. */
function fakeHost(name: 'github' | 'gitlab', remotes: string, repositories: RemoteRepository[]) {
  const owners: RepositoryOwner[] = [{ host: name, login: 'acme', kind: 'organization' }];
  const bare = (project: string): string => join(remotes, `${name}-${project.replaceAll('/', '-')}.git`);
  const seed = (project: string): void => {
    const work = mkdtempSync(join(tmpdir(), 'swarmloop-seed-'));
    sh(work, 'init', '-b', 'main');
    writeFileSync(join(work, 'README.md'), 'hello\n');
    sh(work, 'add', '.');
    sh(work, 'commit', '-m', 'initial');
    sh(work, 'clone', '--bare', work, bare(project));
  };
  const list = jest.fn(async () => ({ repositories, more: false, httpCalls: [] }));
  const create = jest.fn(async (draft: { owner: RepositoryOwner; name: string; isPublic: boolean }) => {
    seed(`${draft.owner.login}/${draft.name}`);
    return {
      repository: {
        host: name,
        owner: draft.owner.login,
        name: draft.name,
        visibility: draft.isPublic ? ('public' as const) : ('private' as const),
        defaultBranch: 'main',
      },
      httpCalls: [],
    };
  });
  const read = jest.fn(async (_project: string) => ({ branch: 'main', sha: 'a', httpCalls: [] }));
  const host = {
    name,
    selected: () => ({
      name,
      token: TOKEN,
      tokenKey: `${name.toUpperCase()}_TOKEN`,
      baseUrl: `https://${name}.example`,
    }),
    listRepositories: list,
    listOwners: async () => ({ owners, httpCalls: [] }),
    createRepository: create,
    readDefaultHead: read,
    cloneUrl: bare,
    cloneEnv: () => ({ GIT_TERMINAL_PROMPT: '0' }),
    matchesOrigin: (origin: string) => origin.includes(`${name}.example`) || origin.includes(`${name}-`),
  } as unknown as CodeHost;
  return { host, seed, list, create, read };
}

function harness(options: {
  repos?: string[];
  github?: RemoteRepository[];
  gitlab?: RemoteRepository[];
  token?: string;
}) {
  const base = mkdtempSync(join(tmpdir(), 'swarmloop-remote-'));
  const checkouts = join(base, 'checkouts');
  const remotes = join(base, 'remotes');
  mkdirSync(checkouts);
  mkdirSync(remotes);
  const github = fakeHost('github', remotes, options.github ?? []);
  const gitlab = fakeHost('gitlab', remotes, options.gitlab ?? []);
  const token = options.token ?? TOKEN;
  const hosts = {
    forRun: () => Promise.resolve(hosts),
    forOrigin: (origin: string) =>
      (['github', 'gitlab'] as const).find((name) =>
        (name === 'github' ? github : gitlab).host.matchesOrigin(origin),
      ) ?? null,
    names: ['github', 'gitlab'],
    has: (name: string) => name === 'github' || name === 'gitlab',
    byName: (name: string) => (name === 'github' ? github.host : gitlab.host),
    credentials: (name: string) => ({ ...(name === 'github' ? github.host : gitlab.host).selected(), token }),
    requiredCredentials: (name: string) => {
      if (!token) {
        throw new Error(`${name.toUpperCase()}_TOKEN is missing`);
      }
    },
  } as unknown as CodeHostRegistry & { forRun(): Promise<RunHosts> };
  const clock = new FakeClock();
  const saveCheckout = jest.fn(async () => undefined);
  const service = new RemoteRepositories(
    {
      env: testEnv({ CHECKOUTS_ROOT: checkouts, SWARMLOOP_ROOT: base, SWARMLOOP_REPOS: options.repos ?? [] }),
    },
    clock,
    hosts,
    { saveCheckout } as never,
  );
  return { service, checkouts, remotes, clock, github, gitlab, saveCheckout };
}

const call = (statusCode: number) => ({
  provider: 'github',
  method: 'GET',
  url: 'https://api.github.example/repos/acme/demo',
  statusCode,
  durationMs: 1,
  error: null,
});

const repo = (host: 'github' | 'gitlab', owner: string, name: string): RemoteRepository => ({
  host,
  owner,
  name,
  visibility: 'private',
  defaultBranch: 'main',
});

/** Makes `git clone` fail with the given stderr for the first `times` calls; every other git call and later clones run for real. */
function failClone(stderr: string, times: number): jest.SpyInstance {
  const real = jest.requireActual<typeof gitModule>('../../git/git').git;
  let failed = 0;
  return jest.spyOn(gitModule, 'git').mockImplementation(async (args, env, options) => {
    if (args[0] === 'clone' && failed < times) {
      failed += 1;
      throw Object.assign(new Error('Command failed: git clone'), { stderr, code: 128 });
    }
    return real(args, env, options);
  });
}

describe('RemoteRepositories', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('lists nothing and says why when no host has a token', async () => {
    const { service, github } = harness({ token: '' });
    const view = await service.list();
    expect(view).toEqual({
      repositories: [],
      owners: [],
      reason: 'GITHUB_TOKEN or GITLAB_TOKEN is missing',
      allowedNames: [],
      loading: false,
      error: null,
    });
    expect(github.list).not.toHaveBeenCalled();
  });

  it('merges both hosts and marks the repositories that are cloned', async () => {
    const { service, checkouts, github } = harness({
      github: [repo('github', 'acme', 'demo'), repo('github', 'acme', 'other')],
      gitlab: [repo('gitlab', 'team', 'tool')],
    });
    github.seed('acme/demo');
    await service.clone('demo', 'ana');
    expect(existsSync(join(checkouts, 'demo', 'README.md'))).toBe(true);
    // The fake clones from a path; a real clone's origin is the host's url.
    sh(join(checkouts, 'demo'), 'remote', 'set-url', 'origin', 'https://github.example/acme/demo.git');
    const view = await service.list();
    expect(view.repositories.map((entry) => [entry.owner, entry.name, entry.cloned])).toEqual([
      ['acme', 'demo', true],
      ['acme', 'other', false],
      ['team', 'tool', false],
    ]);
    expect(view.owners.map((owner) => owner.host)).toEqual(['github', 'gitlab']);
  });

  it('keeps a token out of the clone config', async () => {
    const { service, checkouts, github } = harness({ github: [repo('github', 'acme', 'demo')] });
    github.seed('acme/demo');
    await service.clone('demo', null);
    expect(readFileSync(join(checkouts, 'demo', '.git', 'config'), 'utf8')).not.toContain(TOKEN);
  });

  /** A folder under the checkouts that is a clone of `url`. */
  function cloneOf(checkouts: string, folder: string, url: string): void {
    mkdirSync(join(checkouts, folder));
    sh(join(checkouts, folder), 'init', '-b', 'main');
    sh(join(checkouts, folder), 'remote', 'add', 'origin', url);
  }

  it('lists a repository whose bare folder belongs to another remote as not cloned, with no block', async () => {
    const { service, checkouts } = harness({ github: [repo('github', 'acme', 'demo')] });
    cloneOf(checkouts, 'demo', 'https://elsewhere.example/x/demo.git');
    const [entry] = (await service.list()).repositories;
    expect(entry).toMatchObject({ owner: 'acme', name: 'demo', cloned: false });
    expect(entry?.blocked).toBeUndefined();
  });

  it('lists a repository cloned into its owner folder as cloned', async () => {
    const { service, checkouts } = harness({ github: [repo('github', 'acme', 'demo')] });
    cloneOf(checkouts, 'demo', 'https://elsewhere.example/x/demo.git');
    cloneOf(checkouts, 'demo-acme', 'https://github.example/acme/demo.git');
    const [entry] = (await service.list()).repositories;
    expect(entry).toMatchObject({ cloned: true });
    expect(await service.clone('acme/demo', null)).toBe('demo-acme');
  });

  it('blocks a repository whose bare folder and owner folder both belong to other remotes, and says why', async () => {
    const { service, checkouts, github } = harness({ github: [repo('github', 'acme', 'demo')] });
    github.seed('acme/demo');
    cloneOf(checkouts, 'demo', 'https://elsewhere.example/x/demo.git');
    cloneOf(checkouts, 'demo-acme', 'https://elsewhere.example/y/demo.git');
    const [entry] = (await service.list()).repositories;
    expect(entry).toMatchObject({ cloned: false });
    expect(entry?.blocked).toBe('acme/demo cannot be cloned: the folders demo and demo-acme hold other remotes');
    await expect(service.clone('acme/demo', null)).rejects.toThrow('acme/demo cannot be cloned: the folders demo and');
  });

  it('picks a repository by owner and name when two owners share its name', async () => {
    const { service, checkouts, github, gitlab } = harness({
      github: [repo('github', 'acme', 'demo')],
      gitlab: [repo('gitlab', 'team', 'demo')],
    });
    github.seed('acme/demo');
    gitlab.seed('team/demo');
    await expect(service.clone('demo', null)).rejects.toThrow(
      'demo matches several repositories: acme/demo, team/demo',
    );
    expect(await service.offers('team/demo')).toBe(true);
    expect(await service.offers('other/demo')).toBe(false);
    expect(await service.clone('team/demo', null)).toBe('demo');
    expect(existsSync(join(checkouts, 'demo', 'README.md'))).toBe(true);
  });

  it('clones a fork into <name>-<owner> when its upstream holds the bare folder, and finds it cloned there', async () => {
    const { service, checkouts, github } = harness({
      github: [repo('github', 'alice', 'demo'), repo('github', 'acme', 'demo')],
    });
    github.seed('alice/demo');
    cloneOf(checkouts, 'demo', 'https://github.example/acme/demo.git');
    expect(await service.clone('Alice/demo', null)).toBe('demo-alice');
    expect(existsSync(join(checkouts, 'demo-alice', 'README.md'))).toBe(true);
    sh(join(checkouts, 'demo-alice'), 'remote', 'set-url', 'origin', 'https://github.example/alice/demo.git');
    // A second clone would fail, so a folder returned here was left alone.
    failClone('fatal: Authentication failed', 99);
    expect(await service.clone('alice/demo', null)).toBe('demo-alice');
  });

  it('puts a repository of a nested owner in a folder named by the whole owner path', async () => {
    const { service, checkouts, gitlab } = harness({
      gitlab: [repo('gitlab', 'acme/team/apps', 'demo'), repo('gitlab', 'alice', 'demo')],
    });
    gitlab.seed('acme/team/apps/demo');
    cloneOf(checkouts, 'demo', 'https://gitlab.example/alice/demo.git');
    expect(await service.clone('acme/team/apps/demo', null)).toBe('demo-acme-team-apps');
    expect(existsSync(join(checkouts, 'demo-acme-team-apps', 'README.md'))).toBe(true);
  });

  it('leaves out a repository whose name cannot be a checkout folder', async () => {
    const { service } = harness({ github: [repo('github', 'acme', '.github'), repo('github', 'acme', 'demo')] });
    expect((await service.list()).repositories.map((entry) => entry.name)).toEqual(['demo']);
  });

  it('leaves out and refuses a name that starts with run-', async () => {
    const { service, github } = harness({ github: [repo('github', 'acme', 'run-foo')] });
    expect((await service.list()).repositories).toEqual([]);
    await expect(service.clone('run-foo', null)).rejects.toThrow('run-foo is not a repository');
    await expect(service.create({ host: 'github', owner: 'acme', name: 'run-foo' }, null)).rejects.toThrow(
      'checkout name is invalid',
    );
    expect(github.create).not.toHaveBeenCalled();
  });

  it('never builds a path from a name that cannot be a project', () => {
    const { service } = harness({});
    expect(service.hasFolder('../outside')).toBe(true);
    expect(service.hasFolder('a/b')).toBe(true);
  });

  it('serves the list from the cache for a minute', async () => {
    const hosted = [repo('github', 'acme', 'demo')];
    const { service, clock } = harness({ github: hosted });
    const names = async (): Promise<string[]> => (await service.list()).repositories.map((entry) => entry.name);
    expect(await names()).toEqual(['demo']);
    hosted.push(repo('github', 'acme', 'later'));
    expect(await names()).toEqual(['demo']);
    clock.advance(61_000);
    expect(await names()).toEqual(['demo', 'later']);
  });

  it('lists, clones and creates only the names of SWARMLOOP_REPOS', async () => {
    const { service, github } = harness({
      repos: ['demo'],
      github: [repo('github', 'acme', 'demo'), repo('github', 'acme', 'other')],
    });
    expect((await service.list()).repositories.map((entry) => entry.name)).toEqual(['demo']);
    expect((await service.list()).allowedNames).toEqual(['demo']);
    await expect(service.clone('other', null)).rejects.toThrow('other is not in SWARMLOOP_REPOS');
    await expect(service.create({ host: 'github', owner: 'acme', name: 'other' }, null)).rejects.toThrow(
      'other is not in SWARMLOOP_REPOS',
    );
    expect(github.create).not.toHaveBeenCalled();
  });

  it('creates a private repository, clones it and remembers the checkout', async () => {
    const { service, checkouts, saveCheckout, github } = harness({});
    const entry = await service.create({ host: 'github', owner: 'acme', name: 'fresh' }, 'ana');
    expect(entry).toMatchObject({ owner: 'acme', name: 'fresh', visibility: 'private', cloned: true });
    expect(github.create).toHaveBeenCalledWith(expect.objectContaining({ isPublic: false }));
    expect(existsSync(join(checkouts, 'fresh', 'README.md'))).toBe(true);
    expect(saveCheckout).toHaveBeenCalledWith('fresh', '');
  });

  it('creates a public repository only when asked and refuses an owner or a folder it cannot use', async () => {
    const { service, github } = harness({});
    await service.create({ host: 'github', owner: 'acme', name: 'open', public: true }, null);
    expect(github.create).toHaveBeenCalledWith(expect.objectContaining({ isPublic: true }));
    await expect(service.create({ host: 'github', owner: 'stranger', name: 'x1' }, null)).rejects.toThrow(
      'stranger cannot create repositories',
    );
    await expect(service.create({ host: 'github', owner: 'acme', name: 'open' }, null)).rejects.toThrow(
      'open already exists as a folder',
    );
    await expect(service.create({ host: 'github', owner: 'acme', name: '.bad' }, null)).rejects.toThrow(
      'checkout name is invalid',
    );
  });

  it('passes the host message of a refused create on', async () => {
    const { service, github } = harness({});
    github.create.mockRejectedValueOnce(new FetchFailed('Resource not accessible (needs repo scope)'));
    await expect(service.create({ host: 'github', owner: 'acme', name: 'fresh' }, null)).rejects.toThrow(
      'Resource not accessible (needs repo scope)',
    );
  });

  describe('clone through the git host policy', () => {
    it('clones again after one transient failure', async () => {
      jest.useFakeTimers();
      const { service, checkouts, github } = harness({ github: [repo('github', 'acme', 'demo')] });
      github.seed('acme/demo');
      failClone('fatal: unable to access: Could not resolve host: github.example', 1);
      const cloned = service.clone('demo', null);
      await jest.advanceTimersByTimeAsync(60_000);
      await cloned;
      expect(existsSync(join(checkouts, 'demo', 'README.md'))).toBe(true);
    });

    it('ends in HOST_UNAVAILABLE with a next try and no token when the host stays down', async () => {
      jest.useFakeTimers();
      const { service, github } = harness({ github: [repo('github', 'acme', 'demo')] });
      github.seed('acme/demo');
      failClone(`fatal: unable to access 'https://oauth2:${TOKEN}@github.example/acme/demo.git': Connection reset`, 99);
      const cloned = service.clone('demo', null).then(
        () => null,
        (error: unknown) => error,
      );
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      const error = await cloned;
      expect(error).toBeInstanceOf(HostUnavailable);
      expect((error as HostUnavailable).message).not.toContain(TOKEN);
      expect((error as HostUnavailable).retryAt).toEqual(expect.any(String));
    });

    it.each([
      [
        'refuses the token',
        () => new FetchFailed('GITHUB_TOKEN was rejected', [call(401)]),
        'GITHUB_TOKEN was rejected',
      ],
      ['has no such repository', () => new FetchFailed('read failed: HTTP 404', [call(404)]), 'has no such repository'],
    ])('fails with the host reason when the clone keeps failing and the API %s', async (_name, refusal, reason) => {
      jest.useFakeTimers();
      const { service, github, checkouts } = harness({ github: [repo('github', 'acme', 'demo')] });
      github.seed('acme/demo');
      github.read.mockRejectedValue(refusal());
      failClone('fatal: Authentication failed for https://github.example/acme/demo.git', 99);
      const cloned = service.clone('demo', null).then(
        () => null,
        (error: unknown) => error,
      );
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      const error = await cloned;
      expect(error).not.toBeInstanceOf(HostUnavailable);
      expect((error as Error).message).toContain(reason);
      expect(existsSync(join(checkouts, 'demo'))).toBe(false);
    });

    it('says the clone failed when git answers itself with a failure', async () => {
      const { service, github } = harness({ github: [repo('github', 'acme', 'demo')] });
      github.seed('acme/demo');
      jest
        .spyOn(gitModule, 'git')
        .mockRejectedValue(Object.assign(new Error('x'), { stderr: 'fatal: disk full', code: 1 }));
      await expect(service.clone('demo', null)).rejects.toThrow('clone of acme/demo failed: fatal: disk full');
      expect(github.read).not.toHaveBeenCalled();
    });
  });

  describe('cached reads', () => {
    it('says loading for a host with no snapshot, then lists the stored snapshot', async () => {
      const { service, github } = harness({ github: [repo('github', 'acme', 'one')] });
      expect(await service.cachedList(null)).toMatchObject({ repositories: [], loading: true, error: null });
      expect(github.list).not.toHaveBeenCalled();
      await service.refresh(null, 'github');
      const view = await service.cachedList(null);
      expect(view.repositories.map((entry) => entry.name)).toEqual(['one']);
    });

    it('claims each host without a snapshot once, until its refresh ends', async () => {
      const { service } = harness({});
      expect(await service.claimDue(null)).toEqual(['github', 'gitlab']);
      expect(await service.claimDue(null)).toEqual([]);
      await service.refresh(null, 'github');
      expect(await service.claimDue(null)).toEqual([]);
      service.clearPending(null, 'gitlab');
      expect(await service.claimDue(null)).toEqual(['gitlab']);
    });

    it('claims a host once for two reads at the same time', async () => {
      const { service } = harness({});
      const claims = await Promise.all([service.claimDue(null), service.claimDue(null)]);
      expect(claims.flat().sort()).toEqual(['github', 'gitlab']);
    });

    it('lists a stale snapshot at once and claims its refresh', async () => {
      const { service, clock } = harness({ github: [repo('github', 'acme', 'one')] });
      await service.refresh(null, 'github');
      await service.refresh(null, 'gitlab');
      expect(await service.claimDue(null)).toEqual([]);
      clock.advance(60_000);
      expect((await service.cachedList(null)).repositories).toHaveLength(1);
      expect(await service.claimDue(null)).toEqual(['github', 'gitlab']);
    });

    it('keeps a failed refresh as an error named by the host, rethrows it and clears the pending mark', async () => {
      const { service, github } = harness({});
      github.list.mockRejectedValueOnce(new HostUnavailable('GitHub', 'is down', '2026-01-01T00:01:00.000Z'));
      await service.claimDue(null);
      await expect(service.refresh(null, 'github')).rejects.toThrow('is down');
      const view = await service.cachedList(null);
      expect(view.error).toBe('GitHub: GitHub did not answer: is down; next try at 2026-01-01T00:01:00.000Z');
      expect(view.loading).toBe(true);
      expect(await service.claimDue(null)).toEqual([]);
      service.retry(null);
      expect((await service.cachedList(null)).error).toBeNull();
      expect(await service.claimDue(null)).toEqual(['github']);
    });

    it('lists a created repository in the cached list at once', async () => {
      const { service } = harness({});
      await service.refresh(null, 'github');
      await service.create({ host: 'github', owner: 'acme', name: 'fresh', public: false }, null);
      const view = await service.cachedList(null);
      expect(view.repositories.map((entry) => entry.name)).toEqual(['fresh']);
    });
  });
});
