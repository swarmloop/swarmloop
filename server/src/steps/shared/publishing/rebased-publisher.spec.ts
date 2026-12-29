import { chmodSync, existsSync, readFileSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { featureWorktree, git } from '../../../testing/runs.spec-helpers';
import * as commitGit from '../../commit/git';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import {
  GitAuthorRefused,
  GitCommandFailed,
  HostUnavailable,
  SwarmloopError,
} from '../../../core/errors/swarmloop-error';
import { GitRuleRefused } from '../../../core/errors/git-rule-refused';
import { RebasedPublisher } from './rebased-publisher';
import { worktreesFingerprint } from '../visits/gate';

const branch = 'feature/proj-80-ship-the-field';
const HOST_ORIGIN = 'https://gitlab.example/group/demo.git';

/** The identity of a run with no person: its commits keep the server's. */
const noPerson = async () => null;

/** The access of a run where the named repositories are read only and the rest are written. */
function accessOf(readOnly: string[]) {
  return { written: async (_run: unknown, names: string[]) => names.filter((name) => !readOnly.includes(name)) };
}

async function setup(readOnly: string[] = []) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-publisher-'));
  const { tree } = featureWorktree(root, 'proj-80');
  writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
  git(tree, ['add', 'src/field.ts']);
  git(tree, ['commit', '-m', 'field']);
  const origin = git(tree, ['remote', 'get-url', 'origin']);
  const registry = {
    has: () => false,
    readerFor: () => () => Promise.resolve(),
    forRun: () => Promise.resolve(registry),
  };
  const stored: { origin: string | null } = { origin };
  const checkouts = { originOf: async () => stored.origin };
  const publisher = new RebasedPublisher(
    { clock: new FakeClock() } as never,
    registry as never,
    checkouts as never,
    accessOf(readOnly) as never,
  );
  const remoteTip = () => git(tree, ['ls-remote', origin, `refs/heads/${branch}`]).split(/\s/)[0];
  return { tree: { repo: 'demo', path: tree }, origin, publisher, remoteTip, stored };
}

/** Records one line per push the bare repository at `origin` receives, and returns how many it has received. */
function countPushes(origin: string): () => number {
  const log = join(origin, 'pushes.log');
  const hook = join(origin, 'hooks', 'pre-receive');
  writeFileSync(hook, `#!/bin/sh\necho push >> "${log}"\n`);
  chmodSync(hook, 0o755);
  return () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0);
}

/** Makes the first push of the publisher fail with an error that is not a passing outage, after it reached the remote or before; every other git call runs for real. */
function loseFirstPush(reaches: boolean): void {
  const real = commitGit.gitAt;
  let lost = false;
  jest.spyOn(commitGit, 'gitAt').mockImplementation(async (...args) => {
    if (lost || !args[1].includes('push')) return real(...args);
    lost = true;
    if (reaches) await real(...args);
    throw new Error('push result unknown');
  });
}

describe('RebasedPublisher unknown push result', () => {
  afterEach(() => jest.restoreAllMocks());

  it('takes a push that landed before the error as done, without pushing again', async () => {
    const { tree, origin, publisher, remoteTip } = await setup();
    const pushes = countPushes(origin);
    loseFirstPush(true);
    await expect(
      publisher.pushRef(
        tree,
        branch,
        null,
        { id: 1, parentRunId: null, codeHost: '', startedBy: null },
        origin,
        'commit',
        noPerson,
      ),
    ).resolves.toBe(true);
    expect(pushes()).toBe(1);
    expect(remoteTip()).toBe(git(tree.path, ['rev-parse', 'HEAD']));
    expect(git(tree.path, ['rev-parse', `refs/remotes/origin/${branch}`])).toBe(remoteTip());
  });

  it('pushes again with the lease when the remote still has the tip the lease expects', async () => {
    const { tree, origin, publisher, remoteTip } = await setup();
    const pushes = countPushes(origin);
    loseFirstPush(false);
    await expect(
      publisher.pushRef(
        tree,
        branch,
        null,
        { id: 1, parentRunId: null, codeHost: '', startedBy: null },
        origin,
        'commit',
        noPerson,
      ),
    ).resolves.toBe(true);
    expect(pushes()).toBe(1);
    expect(remoteTip()).toBe(git(tree.path, ['rev-parse', 'HEAD']));
  });

  it('stops with the error when the remote tip is neither of them', async () => {
    const { tree, origin, publisher } = await setup();
    git(tree.path, ['push', origin, `main:refs/heads/${branch}`]);
    const pushes = countPushes(origin);
    loseFirstPush(false);
    await expect(
      publisher.pushRef(
        tree,
        branch,
        null,
        { id: 1, parentRunId: null, codeHost: '', startedBy: null },
        origin,
        'commit',
        noPerson,
      ),
    ).rejects.toThrow('push result unknown');
    expect(pushes()).toBe(0);
  });
});

/** Makes the push of the publisher end the way git does when it never got the host's answer: exit 128 and a TLS text. */
function dropPushes(times: number): void {
  const real = commitGit.gitAt;
  let dropped = 0;
  jest.spyOn(commitGit, 'gitAt').mockImplementation(async (...args) => {
    if (dropped >= times || !args[1].includes('push')) return real(...args);
    dropped += 1;
    throw new GitCommandFailed(
      'demo push failed: fatal: gnutls_handshake() failed: The TLS connection was non-properly terminated',
      128,
      false,
    );
  });
}

describe('RebasedPublisher host outage', () => {
  beforeEach(() => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
  });

  afterEach(() => jest.restoreAllMocks());

  it("pushes again when the first push ends without the host's answer", async () => {
    const { tree, origin, publisher, remoteTip } = await setup();
    dropPushes(1);
    await expect(
      publisher.pushRef(
        tree,
        branch,
        null,
        { id: 1, parentRunId: null, codeHost: '', startedBy: null },
        origin,
        'commit',
        noPerson,
      ),
    ).resolves.toBe(true);
    expect(remoteTip()).toBe(git(tree.path, ['rev-parse', 'HEAD']));
  });

  it("waits with a next try when every push ends without an answer and the host's API answers", async () => {
    const { tree, origin, publisher } = await setup();
    dropPushes(99);
    const error = await publisher
      .pushRef(
        tree,
        branch,
        null,
        { id: 1, parentRunId: null, codeHost: '', startedBy: null },
        origin,
        'commit',
        noPerson,
      )
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HostUnavailable);
    expect((error as HostUnavailable).retryAt).toEqual(expect.any(String));
  });
});

describe('RebasedPublisher host rule refusal', () => {
  const run = { id: 1, parentRunId: null, codeHost: '', startedBy: null };

  afterEach(() => jest.restoreAllMocks());

  function refuseWith(origin: string, message: string): void {
    const hook = join(origin, 'hooks', 'pre-receive');
    writeFileSync(hook, `#!/bin/sh\necho "${message}" >&2\nexit 1\n`);
    chmodSync(hook, 0o755);
  }

  it('throws the refusal with the host words and the head commit message for a commit', async () => {
    const { tree, origin, publisher } = await setup();
    refuseWith(origin, 'commit message must be conventional');
    const refused = await publisher
      .pushRef(tree, branch, null, run, origin, 'commit', noPerson)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(GitRuleRefused);
    expect(refused).toMatchObject({ kind: 'commit', name: 'field' });
    expect((refused as GitRuleRefused).hostMessage).toContain('remote rejected');
  });

  it('throws the refusal with the branch as the refused name for a branch', async () => {
    const { tree, origin, publisher } = await setup();
    refuseWith(origin, 'branch name refused');
    await expect(publisher.pushRef(tree, branch, null, run, origin, 'branch', noPerson)).rejects.toMatchObject({
      kind: 'branch',
      name: branch,
    });
  });

  it('throws an author refusal with the head commit and the address the host names, not a name refusal', async () => {
    const { tree, origin, publisher } = await setup();
    refuseWith(
      origin,
      "GitLab: You cannot push commits for 'dev@example.com'. You can only push commits if the committer email is one of your own verified emails.",
    );
    const refused = await publisher
      .pushRef(tree, branch, null, run, origin, 'commit', noPerson)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(GitAuthorRefused);
    expect(refused).not.toBeInstanceOf(GitRuleRefused);
    expect(refused).toMatchObject({ commit: git(tree.path, ['rev-parse', 'HEAD']), address: 'dev@example.com' });
  });

  it('reads the address of a refused commit from its author when the host line names none', async () => {
    const { tree, origin, publisher } = await setup();
    const real = commitGit.gitAt;
    jest.spyOn(commitGit, 'gitAt').mockImplementation(async (...args) => {
      if (!args[1].includes('push')) return real(...args);
      throw new SwarmloopError(
        'demo push failed: ! [remote rejected] HEAD -> feature/x (push declined due to email privacy restrictions)',
      );
    });
    const refused = await publisher
      .pushRef(tree, branch, null, run, origin, 'commit', noPerson)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(GitAuthorRefused);
    expect((refused as GitAuthorRefused).address).toBe(git(tree.path, ['log', '-1', '--format=%ae']));
  });

  it('leaves a non-fast-forward rejection a plain push error', async () => {
    const { tree, origin, publisher } = await setup();
    const other = git(tree.path, ['commit-tree', '-m', 'other', 'HEAD^{tree}']);
    git(tree.path, ['push', origin, `${other}:refs/heads/${branch}`]);
    const refused = await publisher
      .pushRef(tree, branch, null, run, origin, 'commit', noPerson)
      .catch((error: unknown) => error);
    expect(refused).not.toBeInstanceOf(GitRuleRefused);
    expect((refused as Error).message).toContain('push failed');
  });
});

describe('RebasedPublisher changed projects only', () => {
  afterEach(() => jest.restoreAllMocks());

  /** A worktree on the run's branch with no commit beyond main, and a publisher that reads the worktrees under `root`. */
  async function unchangedWorld() {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-publisher-unchanged-'));
    const { tree } = featureWorktree(root, 'proj-80');
    const origin = git(tree, ['remote', 'get-url', 'origin']);
    const registry = { has: () => false, readerFor: () => null, forRun: () => Promise.resolve(registry) };
    const written: string[] = [];
    const kernel = {
      config: { env: { SWARMLOOP_ROOT: root } },
      runs: { findRun: () => Promise.resolve({ key: 'proj-80', prompt: null, codeHost: '', startedBy: null }) },
      documents: {
        putDocument: (_run: unknown, _kind: string, body: string) => Promise.resolve(void written.push(body)),
      },
    };
    const stored: { origin: string | null } = { origin };
    const checkouts = { originOf: async () => stored.origin };
    const publisher = new RebasedPublisher(
      kernel as never,
      registry as never,
      checkouts as never,
      accessOf([]) as never,
    );
    jest.spyOn(publisher, 'stampRefs').mockResolvedValue();
    const remoteTip = () => git(tree, ['ls-remote', origin, `refs/heads/${branch}`]).split(/\s/)[0];
    return { tree: { repo: 'demo', path: tree }, publisher, written, remoteTip, stored };
  }

  it('records no pipeline ref for a tree whose head is its base', async () => {
    const { tree, publisher, stored } = await unchangedWorld();
    stored.origin = HOST_ORIGIN;
    const written: string[] = [];

    const recorded = await publisher.rememberRefs({ id: 1, parentRunId: null, prompt: null }, [tree], branch, (body) =>
      Promise.resolve(void written.push(body)),
    );

    expect(recorded).toBe(false);
    expect(written).toEqual([]);
  });

  it('records the pipeline ref of a tree with a commit beyond its base', async () => {
    const { tree, publisher, stored } = await setup();
    stored.origin = HOST_ORIGIN;
    const written: string[] = [];

    const recorded = await publisher.rememberRefs({ id: 1, parentRunId: null, prompt: null }, [tree], branch, (body) =>
      Promise.resolve(void written.push(body)),
    );

    expect(recorded).toBe(true);
    expect(written.join('')).toContain('project: group/demo');
  });

  it.each([null, ''])('records no pipeline ref and pushes nothing for a stored origin of %p', async (none) => {
    const { tree, publisher, stored, remoteTip } = await setup();
    stored.origin = none;
    const written: string[] = [];

    await expect(publisher.origin(tree)).resolves.toBeNull();
    await publisher.rememberRefs({ id: 1, parentRunId: null, prompt: null }, [tree], branch, (body) =>
      Promise.resolve(void written.push(body)),
    );
    expect(written).toEqual([]);
    expect(remoteTip()).toBe('');
  });

  it('measures a tree against the branch the prompt names', async () => {
    const { tree, publisher } = await setup();
    git(tree.path, ['push', 'origin', 'HEAD:refs/heads/feature/PARENT-1-epic']);
    git(tree.path, ['fetch', 'origin']);

    await expect(publisher.hasOwnWork(tree, null)).resolves.toBe(true);
    await expect(publisher.hasOwnWork(tree, 'feature/PARENT-1-epic')).resolves.toBe(false);
  });

  it('does not push a tree with no commit beyond its base and no branch on origin', async () => {
    const { tree, publisher, written, remoteTip } = await unchangedWorld();

    await publisher.publishRebased('proj-80', branch, [{ repo: tree.repo, tip: null }], noPerson);

    expect(remoteTip()).toBe('');
    expect(written).toEqual([]);
  });

  it.each([null, ''])('publishes nothing when the stored origin is %p, whatever git shows', async (none) => {
    const { tree, publisher, remoteTip, stored } = await unchangedWorld();
    writeFileSync(join(tree.path, 'src', 'field.ts'), 'export const field = 1;\n');
    git(tree.path, ['add', 'src/field.ts']);
    git(tree.path, ['commit', '-m', 'field']);
    stored.origin = none;

    await publisher.publishRebased('proj-80', branch, [{ repo: tree.repo, tip: null }], noPerson);

    expect(remoteTip()).toBe('');
  });

  it('pushes a tree with a commit beyond its base', async () => {
    const { tree, publisher, remoteTip } = await unchangedWorld();
    writeFileSync(join(tree.path, 'src', 'field.ts'), 'export const field = 1;\n');
    git(tree.path, ['add', 'src/field.ts']);
    git(tree.path, ['commit', '-m', 'field']);

    await publisher.publishRebased('proj-80', branch, [{ repo: tree.repo, tip: null }], noPerson);

    expect(remoteTip()).toBe(git(tree.path, ['rev-parse', 'HEAD']));
  });

  it('pushes a tree with no commit of its own when its branch is already on origin', async () => {
    const { tree, publisher, remoteTip } = await unchangedWorld();
    const early = git(tree.path, ['commit-tree', '-m', 'early', 'HEAD^{tree}']);
    git(tree.path, ['push', git(tree.path, ['remote', 'get-url', 'origin']), `${early}:refs/heads/${branch}`]);

    await publisher.publishRebased('proj-80', branch, [{ repo: tree.repo, tip: early }], noPerson);

    expect(remoteTip()).toBe(git(tree.path, ['rev-parse', 'HEAD']));
  });
});

describe('RebasedPublisher run identity', () => {
  const ann = { name: 'Ann Lee', email: '1+ann@users.noreply.gitlab.example' };
  const run = { id: 1, parentRunId: null, codeHost: '', startedBy: 'ann' };
  const asAnn = async () => ann;
  const AUTHORED = '2020-01-02T03:04:05Z';
  const bob = ['-c', 'user.name=Bob', '-c', 'user.email=bob@home.example'];

  /** One commit already on the remote, and one more made by Bob on top of it and not pushed. */
  async function pushedAndUnpushed() {
    const world = await setup();
    const { tree, origin } = world;
    git(tree.path, ['push', origin, `HEAD:refs/heads/${branch}`]);
    git(tree.path, ['update-ref', `refs/remotes/origin/${branch}`, 'HEAD']);
    const pushed = git(tree.path, ['rev-parse', 'HEAD']);
    writeFileSync(join(tree.path, 'src', 'more.ts'), 'export const more = 2;\n');
    git(tree.path, ['add', 'src/more.ts']);
    git(tree.path, [...bob, 'commit', '-m', 'more', '--date', AUTHORED]);
    return { ...world, pushed };
  }

  /** The commit at the remote's tip, as `author|committer|date|message`. */
  function remoteTipFacts(origin: string): string {
    return git(origin, ['log', '-1', '--date=unix', '--format=%an <%ae>|%cn <%ce>|%ad|%s', branch]);
  }

  it('pushes an unpushed commit of another author as the person, with its tree, message and author date', async () => {
    const { tree, origin, publisher, pushed } = await pushedAndUnpushed();
    const treeBefore = git(tree.path, ['rev-parse', 'HEAD^{tree}']);

    await publisher.pushRef(tree, branch, pushed, run, origin, 'commit', asAnn);

    expect(remoteTipFacts(origin)).toBe(
      `Ann Lee <${ann.email}>|Ann Lee <${ann.email}>|${Date.parse(AUTHORED) / 1000}|more`,
    );
    expect(git(origin, ['rev-parse', `${branch}^{tree}`])).toBe(treeBefore);
    expect(git(origin, ['rev-parse', `${branch}^`])).toBe(pushed);
    expect(git(tree.path, ['rev-parse', 'HEAD'])).toBe(git(origin, ['rev-parse', branch]));
    expect(git(tree.path, ['status', '--porcelain'])).toBe('');
  });

  it('does the same after a rebase that replays the commit of another author onto a moved base', async () => {
    const { tree, origin, publisher } = await setup();
    const moved = git(tree.path, ['commit-tree', '-p', 'main', '-m', 'moved', 'main^{tree}']);
    git(tree.path, ['update-ref', 'refs/remotes/origin/moved', moved]);
    git(tree.path, ['rebase', '--onto', moved, 'main']);
    expect(git(tree.path, ['log', '-1', '--format=%an'])).toBe('Dev');

    await publisher.pushRef(tree, branch, null, run, origin, 'commit', asAnn);

    expect(git(origin, ['log', '-1', '--format=%an <%ae>|%cn <%ce>|%s', branch])).toBe(
      `Ann Lee <${ann.email}>|Ann Lee <${ann.email}>|field`,
    );
    expect(git(origin, ['rev-parse', `${branch}^`])).toBe(moved);
  });

  it('keeps the commits as they are for a run with no person', async () => {
    const { tree, origin, publisher, pushed } = await pushedAndUnpushed();
    const before = git(tree.path, ['rev-parse', 'HEAD']);

    await publisher.pushRef(tree, branch, pushed, run, origin, 'commit', noPerson);

    expect(git(origin, ['rev-parse', branch])).toBe(before);
    expect(remoteTipFacts(origin)).toContain('Bob <bob@home.example>|Bob <bob@home.example>');
  });

  it('asks for the identity only when a commit is not on the remote yet', async () => {
    const { tree, origin, publisher } = await setup();
    git(tree.path, ['push', origin, `HEAD:refs/heads/${branch}`]);
    git(tree.path, ['update-ref', `refs/remotes/origin/${branch}`, 'HEAD']);
    const unread = async () => {
      throw new Error('the identity was read');
    };

    await expect(publisher.pushRef(tree, branch, null, run, origin, 'commit', unread)).resolves.toBe(true);
  });
});

describe('RebasedPublisher written repositories', () => {
  it('answers which names are written with the access reader', async () => {
    const access = { written: async (_run: unknown, names: string[]) => names.filter((name) => name !== 'server') };
    const publisher = new RebasedPublisher({} as never, {} as never, {} as never, access as never);

    await expect(publisher.written({ id: 1, parentRunId: null }, ['web', 'server'])).resolves.toEqual(['web']);
  });
});

describe('RebasedPublisher read-only repositories', () => {
  const run = { id: 1, parentRunId: null, codeHost: '', startedBy: null };

  /** The worktrees `demo` (written) and `other` (read only) of one run, each with a commit of its own, and their origins. */
  async function twoRepos() {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-publisher-read-only-'));
    const demo = featureWorktree(root, 'proj-80').tree;
    const other = featureWorktree(root, 'proj-80', 'other').tree;
    for (const tree of [demo, other]) {
      writeFileSync(join(tree, 'src', 'field.ts'), 'export const field = 1;\n');
      git(tree, ['add', 'src/field.ts']);
      git(tree, ['commit', '-m', 'field']);
    }
    const origins: Record<string, string> = {
      demo: git(demo, ['remote', 'get-url', 'origin']),
      other: git(other, ['remote', 'get-url', 'origin']),
    };
    const written: string[] = [];
    const stamped: string[] = [];
    const registry = { has: () => false, readerFor: () => null, forRun: () => Promise.resolve(registry) };
    const kernel = {
      config: { env: { SWARMLOOP_ROOT: root } },
      runs: { findRun: () => Promise.resolve({ key: 'proj-80', prompt: null, ...run }) },
      documents: {
        putDocument: (_run: unknown, _kind: string, body: string) => Promise.resolve(void written.push(body)),
        stampLatest: (_run: unknown, _kind: string, stamp: { fingerprint: string }) =>
          Promise.resolve(void stamped.push(stamp.fingerprint)),
      },
    };
    const checkouts = { originOf: async (repo: string) => origins[repo] };
    const publisher = new RebasedPublisher(
      kernel as never,
      registry as never,
      checkouts as never,
      accessOf(['other']) as never,
    );
    return { demo, other, origins, publisher, written, stamped };
  }

  it('pushRef refuses a read-only repository, naming it, and the origin gets no ref', async () => {
    const { tree, origin, publisher, remoteTip } = await setup(['demo']);
    const pushes = countPushes(origin);

    await expect(publisher.pushRef(tree, branch, null, run, origin, 'commit', noPerson)).rejects.toThrow(
      'demo is read only and is never pushed',
    );
    expect(pushes()).toBe(0);
    expect(remoteTip()).toBe('');
  });

  it('publishRebased pushes, records and fingerprints only the written repository', async () => {
    const { demo, origins, publisher, stamped } = await twoRepos();

    await publisher.publishRebased(
      'proj-80',
      branch,
      [
        { repo: 'demo', tip: null },
        { repo: 'other', tip: null },
      ],
      noPerson,
    );

    expect(git(origins.demo, ['rev-parse', `refs/heads/${branch}`])).toBe(git(demo, ['rev-parse', 'HEAD']));
    expect(git(origins.other, ['branch', '--list', branch])).toBe('');
    expect(stamped).toEqual([await worktreesFingerprint([demo])]);
  });

  it('records the pipeline ref of the written repository only', async () => {
    const { demo, other, origins, publisher, written } = await twoRepos();
    origins.demo = HOST_ORIGIN;
    origins.other = 'https://gitlab.example/group/other.git';

    await publisher.rememberRefs(
      { ...run, prompt: null },
      [
        { repo: 'demo', path: demo },
        { repo: 'other', path: other },
      ],
      branch,
      (body) => Promise.resolve(void written.push(body)),
    );

    expect(written.join('')).toContain('project: group/demo');
    expect(written.join('')).not.toContain('group/other');
  });
});
