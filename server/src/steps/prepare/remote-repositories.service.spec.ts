import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { testEnv } from '../../config/env/env.spec-helpers';
import type { RemoteListView, RemoteRepository, RepositoryOwner } from '../../contract/api';
import { viewRead } from '../../contract/views/live-parts';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { FetchFailed, HostUnavailable } from '../../core/errors/swarmloop-error';
import * as gitModule from '../../git/git';
import type { CodeHost } from '../../integrations/code-host/code-host';
import type { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import type { RunHosts } from '../../integrations/code-host/run-hosts';
import { LiveWatches } from '../../live/watch-registry';
import { FakeRemoteLists } from '../../testing/fakes/fake-remote-lists';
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
  /** The logins connected on each host. */
  connected?: Record<string, string[]>;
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
  const origins = new Map<string, string>();
  const saveCheckout = jest.fn(async (name: string, _path: string, origin?: string) => {
    if (origin !== undefined) origins.set(name, origin);
  });
  const originOf = async (name: string) => origins.get(name) ?? null;
  const lists = new FakeRemoteLists();
  const watches = new LiveWatches();
  const connected = options.connected ?? {};
  const connections = {
    addRepository: async () => undefined,
    loginsOn: async (host: string) => connected[host] ?? [],
    health: async (host: string, login: string) => (connected[host]?.includes(login) ? { status: 'ok' } : null),
  };
  const service = new RemoteRepositories(
    {
      env: testEnv({ CHECKOUTS_ROOT: checkouts, SWARMLOOP_ROOT: base, SWARMLOOP_REPOS: options.repos ?? [] }),
    },
    clock,
    hosts,
    { saveCheckout, originOf } as never,
    lists as never,
    connections as never,
    watches,
  );
  return { service, checkouts, remotes, clock, github, gitlab, saveCheckout, origins, lists, watches };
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
    const view = await service.cachedList(null);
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
    const { service, checkouts, github, origins, saveCheckout, remotes } = harness({
      github: [repo('github', 'acme', 'demo'), repo('github', 'acme', 'other')],
      gitlab: [repo('gitlab', 'team', 'tool')],
    });
    await service.refreshDue();
    github.seed('acme/demo');
    await service.clone('demo', 'ana');
    expect(existsSync(join(checkouts, 'demo', 'README.md'))).toBe(true);
    expect(saveCheckout).toHaveBeenCalledWith('demo', '', join(remotes, 'github-acme-demo.git'));
    // The fake clones from a path; a real clone's origin is the host's url.
    origins.set('demo', 'https://github.example/acme/demo.git');
    const view = await service.cachedList(null);
    expect(view.repositories.map((entry) => [entry.owner, entry.name, entry.cloned])).toEqual([
      ['acme', 'demo', true],
      ['acme', 'other', false],
      ['team', 'tool', false],
    ]);
    expect(view.owners.map((owner) => owner.host)).toEqual(['github', 'gitlab']);
  });

  it('keeps a token out of the clone config', async () => {
    const { service, checkouts, github } = harness({ github: [repo('github', 'acme', 'demo')] });
    await service.refreshDue();
    github.seed('acme/demo');
    await service.clone('demo', null);
    expect(readFileSync(join(checkouts, 'demo', '.git', 'config'), 'utf8')).not.toContain(TOKEN);
  });

  /** A folder under the checkouts that is a git folder with the stored origin `url`, or with none. */
  function cloneOf(checkouts: string, folder: string, url: string | null, origins?: Map<string, string>): void {
    mkdirSync(join(checkouts, folder, '.git'), { recursive: true });
    if (url !== null) origins?.set(folder, url);
  }

  it('lists a repository whose bare folder belongs to another remote as not cloned, with no block', async () => {
    const { service, checkouts, origins } = harness({ github: [repo('github', 'acme', 'demo')] });
    await service.refreshDue();
    cloneOf(checkouts, 'demo', 'https://elsewhere.example/x/demo.git', origins);
    const [entry] = (await service.cachedList(null)).repositories;
    expect(entry).toMatchObject({ owner: 'acme', name: 'demo', cloned: false });
    expect(entry?.blocked).toBeUndefined();
  });

  it('does not take a folder with no stored origin for a clone', async () => {
    const { service, checkouts } = harness({ github: [repo('github', 'acme', 'demo')] });
    await service.refreshDue();
    cloneOf(checkouts, 'demo', null);
    const [entry] = (await service.cachedList(null)).repositories;
    expect(entry).toMatchObject({ cloned: false });
    expect(entry?.blocked).toBeUndefined();
  });

  it('shows a repository as cloned from the stored origin of its folder, with no git call', async () => {
    const { service, checkouts, origins } = harness({ github: [repo('github', 'acme', 'demo')] });
    await service.refreshDue();
    cloneOf(checkouts, 'demo', 'https://github.example/acme/demo.git', origins);
    const spy = jest.spyOn(gitModule, 'git');
    const [entry] = (await service.cachedList(null)).repositories;
    expect(entry).toMatchObject({ cloned: true });
    expect(spy).not.toHaveBeenCalled();
  });

  it('lists a repository cloned into its owner folder as cloned', async () => {
    const { service, checkouts, origins } = harness({ github: [repo('github', 'acme', 'demo')] });
    await service.refreshDue();
    cloneOf(checkouts, 'demo', 'https://elsewhere.example/x/demo.git', origins);
    cloneOf(checkouts, 'demo-acme', 'https://github.example/acme/demo.git', origins);
    const [entry] = (await service.cachedList(null)).repositories;
    expect(entry).toMatchObject({ cloned: true });
    expect(await service.clone('acme/demo', null)).toBe('demo-acme');
  });

  it('blocks a repository whose bare folder and owner folder both belong to other remotes, and says why', async () => {
    const { service, checkouts, github, origins } = harness({ github: [repo('github', 'acme', 'demo')] });
    await service.refreshDue();
    github.seed('acme/demo');
    cloneOf(checkouts, 'demo', 'https://elsewhere.example/x/demo.git', origins);
    cloneOf(checkouts, 'demo-acme', 'https://elsewhere.example/y/demo.git', origins);
    const [entry] = (await service.cachedList(null)).repositories;
    expect(entry).toMatchObject({ cloned: false });
    expect(entry?.blocked).toBe('acme/demo cannot be cloned: the folders demo and demo-acme hold other remotes');
    await expect(service.clone('acme/demo', null)).rejects.toThrow('acme/demo cannot be cloned: the folders demo and');
  });

  it('picks a repository by owner and name when two owners share its name', async () => {
    const { service, checkouts, github, gitlab } = harness({
      github: [repo('github', 'acme', 'demo')],
      gitlab: [repo('gitlab', 'team', 'demo')],
    });
    await service.refreshDue();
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
    const { service, checkouts, github, origins } = harness({
      github: [repo('github', 'alice', 'demo'), repo('github', 'acme', 'demo')],
    });
    await service.refreshDue();
    github.seed('alice/demo');
    cloneOf(checkouts, 'demo', 'https://github.example/acme/demo.git', origins);
    expect(await service.clone('Alice/demo', null)).toBe('demo-alice');
    expect(existsSync(join(checkouts, 'demo-alice', 'README.md'))).toBe(true);
    origins.set('demo-alice', 'https://github.example/alice/demo.git');
    // A second clone would fail, so a folder returned here was left alone.
    failClone('fatal: Authentication failed', 99);
    expect(await service.clone('alice/demo', null)).toBe('demo-alice');
  });

  it('puts a repository of a nested owner in a folder named by the whole owner path', async () => {
    const { service, checkouts, gitlab, origins } = harness({
      gitlab: [repo('gitlab', 'acme/team/apps', 'demo'), repo('gitlab', 'alice', 'demo')],
    });
    await service.refreshDue();
    gitlab.seed('acme/team/apps/demo');
    cloneOf(checkouts, 'demo', 'https://gitlab.example/alice/demo.git', origins);
    expect(await service.clone('acme/team/apps/demo', null)).toBe('demo-acme-team-apps');
    expect(existsSync(join(checkouts, 'demo-acme-team-apps', 'README.md'))).toBe(true);
  });

  it('leaves out a repository whose name cannot be a checkout folder', async () => {
    const { service } = harness({ github: [repo('github', 'acme', '.github'), repo('github', 'acme', 'demo')] });
    await service.refreshDue();
    expect((await service.cachedList(null)).repositories.map((entry) => entry.name)).toEqual(['demo']);
  });

  it('leaves out and refuses a name that starts with run-', async () => {
    const { service, github } = harness({ github: [repo('github', 'acme', 'run-foo')] });
    await service.refreshDue();
    expect((await service.cachedList(null)).repositories).toEqual([]);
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

  it('lists, clones and creates only the names of SWARMLOOP_REPOS', async () => {
    const { service, github } = harness({
      repos: ['demo'],
      github: [repo('github', 'acme', 'demo'), repo('github', 'acme', 'other')],
    });
    await service.refreshDue();
    expect((await service.cachedList(null)).repositories.map((entry) => entry.name)).toEqual(['demo']);
    expect((await service.cachedList(null)).allowedNames).toEqual(['demo']);
    await expect(service.clone('other', null)).rejects.toThrow('other is not in SWARMLOOP_REPOS');
    await expect(service.create({ host: 'github', owner: 'acme', name: 'other' }, null)).rejects.toThrow(
      'other is not in SWARMLOOP_REPOS',
    );
    expect(github.create).not.toHaveBeenCalled();
  });

  it('creates a private repository, clones it and remembers the checkout', async () => {
    const { service, checkouts, saveCheckout, github, remotes } = harness({});
    await service.refreshDue();
    const entry = await service.create({ host: 'github', owner: 'acme', name: 'fresh' }, 'ana');
    expect(entry).toMatchObject({ owner: 'acme', name: 'fresh', visibility: 'private', cloned: true });
    expect(github.create).toHaveBeenCalledWith(expect.objectContaining({ isPublic: false }));
    expect(existsSync(join(checkouts, 'fresh', 'README.md'))).toBe(true);
    expect(saveCheckout).toHaveBeenCalledWith('fresh', '', join(remotes, 'github-acme-fresh.git'));
    expect((await service.cachedList('ana')).repositories.map((listed) => listed.name)).toEqual(['fresh']);
  });

  it('tells a watcher of the remote list about a repository it created', async () => {
    const { service, watches } = harness({});
    await service.refreshDue();
    const told: Array<{ event: string; payload: unknown }> = [];
    watches.connect({ id: 's', login: 'ana', emit: (event, payload) => told.push({ event, payload }) });
    const watched = viewRead<unknown, RemoteListView>((_query, login) => service.cachedList(login));
    watches.define('remote', {
      first: (query, login) => watched.first(query, login),
      next: (query, login, state) => watched.next(query, login, state as RemoteListView),
    });
    await watches.watch('s', 'remote', {});
    told.length = 0;
    await service.create({ host: 'github', owner: 'acme', name: 'fresh' }, 'ana');
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({
      event: 'remote',
      payload: { part: { changed: { repositories: [{ name: 'fresh' }] } } },
    });
  });

  it('creates a public repository only when asked and refuses an owner or a folder it cannot use', async () => {
    const { service, github } = harness({});
    await service.refreshDue();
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

  it('asks for a Refresh when the host has no stored list to take the owners from', async () => {
    const { service, github } = harness({});
    await expect(service.create({ host: 'github', owner: 'acme', name: 'fresh' }, null)).rejects.toThrow(
      'press Refresh',
    );
    expect(github.create).not.toHaveBeenCalled();
  });

  it('passes the host message of a refused create on', async () => {
    const { service, github } = harness({});
    await service.refreshDue();
    github.create.mockRejectedValueOnce(new FetchFailed('Resource not accessible (needs repo scope)'));
    await expect(service.create({ host: 'github', owner: 'acme', name: 'fresh' }, null)).rejects.toThrow(
      'Resource not accessible (needs repo scope)',
    );
  });

  describe('clone through the git host policy', () => {
    it('clones again after one transient failure', async () => {
      jest.useFakeTimers();
      const { service, checkouts, github } = harness({ github: [repo('github', 'acme', 'demo')] });
      await service.refreshDue();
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
      await service.refreshDue();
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
      await service.refreshDue();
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
      await service.refreshDue();
      github.seed('acme/demo');
      jest
        .spyOn(gitModule, 'git')
        .mockRejectedValue(Object.assign(new Error('x'), { stderr: 'fatal: disk full', code: 1 }));
      await expect(service.clone('demo', null)).rejects.toThrow('clone of acme/demo failed: fatal: disk full');
      expect(github.read).not.toHaveBeenCalled();
    });
  });

  describe('the stored list', () => {
    it('answers a host with no row as nothing, not loading, without calling the host', async () => {
      const { service, github } = harness({ github: [repo('github', 'acme', 'one')] });
      expect(await service.cachedList(null)).toMatchObject({ repositories: [], loading: false, error: null });
      expect(github.list).not.toHaveBeenCalled();
    });

    it('lists the stored list after a refresh and shows loading while one is pending', async () => {
      const { service, github } = harness({ github: [repo('github', 'acme', 'one')] });
      expect(await service.markPending(null)).toEqual(['github', 'gitlab']);
      expect((await service.cachedList(null)).loading).toBe(true);
      await service.refresh(null, 'github');
      await service.refresh(null, 'gitlab');
      const view = await service.cachedList(null);
      expect(view).toMatchObject({ loading: false, error: null });
      expect(view.repositories.map((entry) => entry.name)).toEqual(['one']);
      expect(github.list).toHaveBeenCalledTimes(1);
    });

    it('clears the pending mark of one host', async () => {
      const { service } = harness({});
      await service.markPending(null);
      await service.clearPending(null, 'github');
      await service.clearPending(null, 'gitlab');
      expect((await service.cachedList(null)).loading).toBe(false);
    });

    it('stores a failed refresh with the time of its try, rethrows it and keeps the old list', async () => {
      const { service, github } = harness({ github: [repo('github', 'acme', 'one')] });
      await service.refresh(null, 'github');
      github.list.mockRejectedValueOnce(new HostUnavailable('GitHub', 'is down', '2026-01-01T00:01:00.000Z'));
      await service.markPending(null);
      await expect(service.refresh(null, 'github')).rejects.toThrow('is down');
      const view = await service.cachedList(null);
      expect(view.error).toContain('GitHub: GitHub did not answer: is down; next try at 2026-01-01T00:01:00.000Z');
      expect(view.error).toContain('tried at');
      expect(view.repositories.map((entry) => entry.name)).toEqual(['one']);
    });

    it('keeps the repository a create added when a refresh of the same row is saving', async () => {
      const { service, lists, github } = harness({});
      await service.refreshDue();
      const held = lists.holdSaves();
      const refreshing = service.refresh(null, 'github');
      await held.reached;
      const creating = service.create({ host: 'github', owner: 'acme', name: 'fresh' }, null);
      // Let the create reach its write while the save is held.
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(github.create).toHaveBeenCalled();
      held.release();
      await Promise.all([refreshing, creating]);
      expect((await service.cachedList(null)).repositories.map((entry) => entry.name)).toEqual(['fresh']);
    });
  });

  describe('refreshDue', () => {
    it('refreshes the env-token row of each host with a token, and a person with no connection reads it', async () => {
      const { service, github, lists } = harness({ github: [repo('github', 'acme', 'one')] });
      await service.refreshDue();
      expect(github.list).toHaveBeenCalledTimes(1);
      expect(await lists.find('', 'github')).not.toBeNull();
      expect((await service.cachedList('bob')).repositories.map((entry) => entry.name)).toEqual(['one']);
    });

    it('refreshes no host without an env token', async () => {
      const { service, github } = harness({ token: '' });
      await service.refreshDue();
      expect(github.list).not.toHaveBeenCalled();
    });

    it('refreshes the row of each connected login, which only that login reads', async () => {
      const { service, github, lists } = harness({
        github: [repo('github', 'acme', 'one')],
        connected: { github: ['ann'] },
      });
      await service.refreshDue();
      expect(github.list).toHaveBeenCalledTimes(2);
      expect(await lists.find('ann', 'github')).not.toBeNull();
      github.list.mockResolvedValue({ repositories: [repo('github', 'acme', 'private')], more: false, httpCalls: [] });
      await service.refresh('ann', 'github');
      expect((await service.cachedList('ann')).repositories.map((entry) => entry.name)).toEqual(['private']);
      expect((await service.cachedList('bob')).repositories.map((entry) => entry.name)).toEqual(['one']);
    });

    it('does not read a host again within a day of its try, and stores a failure and goes on', async () => {
      const { service, github, gitlab, clock } = harness({});
      github.list.mockRejectedValueOnce(new HostUnavailable('GitHub', 'is down', '2026-01-01T00:01:00.000Z'));
      await service.refreshDue();
      expect(github.list).toHaveBeenCalledTimes(1);
      expect(gitlab.list).toHaveBeenCalledTimes(1);
      expect((await service.cachedList(null)).error).toContain('is down');
      clock.advance(23 * 3_600_000);
      await service.refreshDue();
      expect(github.list).toHaveBeenCalledTimes(1);
      clock.advance(3_600_000);
      await service.refreshDue();
      expect(github.list).toHaveBeenCalledTimes(2);
      expect(gitlab.list).toHaveBeenCalledTimes(2);
      expect((await service.cachedList(null)).error).toBeNull();
    });
  });
});
