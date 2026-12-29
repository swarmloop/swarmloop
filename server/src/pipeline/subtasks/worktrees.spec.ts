import { existsSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import type { AppConfig } from '../../config/env/env';
import type { CommitAuthor } from '../../git/git';
import type { Clock } from '../../core/clock';
import type { RunEntity } from '../../history/entities';
import { featureWorktree, git } from '../../testing/runs.spec-helpers';
import { storedOrigin } from '../../testing/stored-origins.spec-helpers';
import type { CheckoutRepository } from '../../history/accounts/checkout.repository';
import type { BaseTips } from '../../steps/shared/prompts/base-tips';
import type { RebasedPublisher } from '../../steps/shared/publishing/rebased-publisher';
import type { DocumentRepository } from '../../history/documents/document.repository';
import { REBASE_JOURNAL } from '../../git/rebase';
import { SubtaskWorktrees } from './worktrees';

/** The record of what a run stood on, kept in memory: `stood` is what it knows, `recorded` what it was told since. */
function memoryTips(stood: string[] = []): { tips: BaseTips; recorded: Record<string, string>[] } {
  const recorded: Record<string, string>[] = [];
  const tips = {
    known: (_run: RunEntity, repos: string[]) =>
      Promise.resolve(Object.fromEntries(repos.map((repo) => [repo, stood]))),
    record: (_run: RunEntity, tip: Record<string, string>) => {
      recorded.push(tip);
      return Promise.resolve();
    },
  } as unknown as BaseTips;
  return { tips, recorded };
}

/** The documents of a run kept in memory: the rebase journal an own-edits commit writes is read back from them. */
function memoryDocuments(): {
  documents: DocumentRepository;
  journal: () => Record<string, { checkpoint: string; ownBase?: string }>;
} {
  const bodies = new Map<string, string>();
  const documents = {
    latestBody: (key: string, kind: string) => Promise.resolve(bodies.get(`${key}/${kind}`) ?? null),
    putDocument: (run: RunEntity, kind: string, body: string) => {
      bodies.set(`${run.key}/${kind}`, body);
      return Promise.resolve();
    },
  } as unknown as DocumentRepository;
  return {
    documents,
    journal: () =>
      JSON.parse(bodies.get(`proj-93/${REBASE_JOURNAL}`) ?? '{}') as Record<
        string,
        { checkpoint: string; ownBase?: string }
      >,
  };
}

/**
 * An epic branch on origin that was rewritten after `tree` took it: main moved, and the branch was made again on the new
 * main with another `epic.ts`. Returns the tip `tree` stands on and the tip origin has now.
 */
function rewriteEpicOnOrigin(tree: string, clone: string, branch: string): { oldTip: string; newTip: string } {
  writeFileSync(join(tree, 'src', 'epic.ts'), 'epic v1\n');
  git(tree, ['add', '.']);
  git(tree, ['commit', '-m', 'epic']);
  const oldTip = git(tree, ['rev-parse', 'HEAD']);
  git(tree, ['push', 'origin', `HEAD:refs/heads/${branch}`]);
  git(clone, ['switch', 'main']);
  writeFileSync(join(clone, 'src', 'moved.ts'), 'moved\n');
  git(clone, ['add', '.']);
  git(clone, ['commit', '-m', 'moved']);
  git(clone, ['push', 'origin', 'main']);
  git(clone, ['switch', '-c', 'epic-rewritten', 'main']);
  writeFileSync(join(clone, 'src', 'epic.ts'), 'epic v2\n');
  git(clone, ['add', '.']);
  git(clone, ['commit', '-m', 'epic rewritten']);
  git(clone, ['push', '--force', 'origin', `epic-rewritten:refs/heads/${branch}`]);
  return { oldTip, newTip: git(clone, ['rev-parse', 'HEAD']) };
}

/** The table of stored origins, for a worktree of a clone: the origin its folder shows. */
const checkoutsOf = (tree: string) => ({ originOf: storedOrigin(tree) }) as unknown as CheckoutRepository;

describe('the worktree of a read-only repository of the parent', () => {
  const branch = 'feature/proj-94-ship-the-field';
  const clock: Clock = { now: () => 0, iso: () => '2026-11-13T00:00:00.000Z' };
  const run = { key: 'proj-94' } as RunEntity;
  /** A publisher for which every repository of the run is read only: `demo` is one. Its hosts are the server's own. */
  const readOnly = { written: async () => [], hostsFor: async () => null } as unknown as RebasedPublisher;
  const setup = async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-read-only-parent-'));
    const { tree } = featureWorktree(root, 'proj-94');
    const config = { env: { SWARMLOOP_ROOT: root, GITLAB_TOKEN: '', GITHUB_TOKEN: '' } } as unknown as AppConfig;
    const commit = (name: string) => {
      writeFileSync(join(tree, 'src', name), `${name}\n`);
      git(tree, ['add', '.']);
      git(tree, ['commit', '-m', name]);
      return git(tree, ['rev-parse', 'HEAD']);
    };
    // The branch on origin has a commit the worktree of the parent does not have.
    const remote = commit('a.ts');
    git(tree, ['push', 'origin', branch]);
    git(tree, ['reset', '--hard', 'HEAD~1']);
    const worktrees = new SubtaskWorktrees(config, clock, memoryTips().tips, checkoutsOf(tree), readOnly);
    return { tree, remote, worktrees };
  };

  it('is not moved to the feature branch', async () => {
    const { tree, remote, worktrees } = await setup();
    const head = git(tree, ['rev-parse', 'HEAD']);

    expect(await worktrees.fastForward(run, ['demo'], branch)).toBeNull();
    expect(git(tree, ['rev-parse', 'HEAD'])).toBe(head);
    expect(git(tree, ['rev-parse', 'HEAD'])).not.toBe(remote);
  });

  it('keeps its uncommitted edits: none is committed on top of the feature branch', async () => {
    const { tree, worktrees } = await setup();
    const head = git(tree, ['rev-parse', 'HEAD']);
    writeFileSync(join(tree, 'src', 'b.ts'), 'b.ts\n');

    const result = await worktrees.commitOwnEdits(
      run,
      ['demo'],
      branch,
      async () => ({ message: () => 'own edits', author: null }),
      false,
    );

    expect(result).toEqual({ committed: null, conflict: null });
    expect(git(tree, ['rev-parse', 'HEAD'])).toBe(head);
    expect(git(tree, ['status', '--porcelain'])).toContain('b.ts');
  });

  it('lists none of its files as conflicting with the feature branch', async () => {
    const { tree, worktrees } = await setup();
    writeFileSync(join(tree, 'src', 'a.ts'), 'local a\n');
    git(tree, ['add', '.']);
    git(tree, ['commit', '-m', 'local a']);

    expect(await worktrees.conflictFiles(run, ['demo'], branch)).toEqual([]);
  });
});

describe('the project of a repository', () => {
  it('comes from the stored origin of its checkout, not from the folder', async () => {
    const config = { env: { SWARMLOOP_ROOT: '/nowhere', GITLAB_TOKEN: '', GITHUB_TOKEN: '' } } as unknown as AppConfig;
    const origins = { originOf: async () => 'https://gitlab.example/group/demo.git' } as unknown as CheckoutRepository;
    const worktrees = new SubtaskWorktrees(config, { now: () => 0, iso: () => '' }, memoryTips().tips, origins);

    expect(await worktrees.projectOf({ key: 'proj-1' } as RunEntity, 'demo')).toBe('group/demo');
  });
});

describe('moving the worktree of the parent to the feature branch', () => {
  const branch = 'feature/proj-92-ship-the-field';
  const clock: Clock = { now: () => 0, iso: () => '2026-11-13T00:00:00.000Z' };
  const setup = async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-fast-forward-'));
    const { tree } = featureWorktree(root, 'proj-92');
    const config = { env: { SWARMLOOP_ROOT: root, GITLAB_TOKEN: '', GITHUB_TOKEN: '' } } as unknown as AppConfig;
    const commit = (name: string) => {
      writeFileSync(join(tree, 'src', name), `${name}\n`);
      git(tree, ['add', '.']);
      git(tree, ['commit', '-m', name]);
      return git(tree, ['rev-parse', 'HEAD']);
    };
    const run = { key: 'proj-92' } as RunEntity;
    return {
      tree,
      commit,
      move: () =>
        new SubtaskWorktrees(config, clock, memoryTips().tips, checkoutsOf(tree)).fastForward(run, ['demo'], branch),
    };
  };

  it('moves the parent worktree to the feature branch and reports nothing', async () => {
    const { tree, commit, move } = await setup();
    const tip = commit('a.ts');
    git(tree, ['push', 'origin', branch]);
    git(tree, ['reset', '--hard', 'HEAD~1']);

    expect(await move()).toBeNull();
    expect(git(tree, ['rev-parse', 'HEAD'])).toBe(tip);
  });

  it('reports both heads and leaves the worktree when it has commits the feature branch lacks', async () => {
    const { tree, commit, move } = await setup();
    const remote = commit('a.ts');
    git(tree, ['push', 'origin', branch]);
    git(tree, ['reset', '--hard', 'HEAD~1']);
    const local = commit('b.ts');

    const note = await move();

    expect(note).toContain(local);
    expect(note).toContain(remote);
    expect(git(tree, ['rev-parse', 'HEAD'])).toBe(local);
  });
});

describe('moving a parent worktree that holds conflicting edits', () => {
  it('leaves the worktree and its edits where they are and names the edits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-fast-forward-edits-'));
    const { tree } = featureWorktree(root, 'proj-98');
    const branch = 'feature/proj-98-ship-the-field';
    const config = { env: { SWARMLOOP_ROOT: root, GITLAB_TOKEN: '', GITHUB_TOKEN: '' } } as unknown as AppConfig;
    const clock: Clock = { now: () => 0, iso: () => '2026-11-13T00:00:00.000Z' };
    writeFileSync(join(tree, 'a.ts'), 'task\n');
    git(tree, ['add', '.']);
    git(tree, ['commit', '-m', 'a']);
    git(tree, ['push', 'origin', branch]);
    git(tree, ['reset', '--hard', 'HEAD~1']);
    const head = git(tree, ['rev-parse', 'HEAD']);
    writeFileSync(join(tree, 'a.ts'), 'own\n');

    const note = await new SubtaskWorktrees(config, clock, memoryTips().tips, checkoutsOf(tree)).fastForward(
      { key: 'proj-98' } as RunEntity,
      ['demo'],
      branch,
    );

    expect(note).toContain('uncommitted edits conflict');
    expect(note).toContain(head);
    expect(git(tree, ['rev-parse', 'HEAD'])).toBe(head);
    expect(git(tree, ['status', '--porcelain'])).toContain('a.ts');
  });
});

describe('committing the own edits of the parent before it is brought to the feature branch', () => {
  const branch = 'feature/proj-93-ship-the-field';
  const clock: Clock = { now: () => 0, iso: () => '2026-11-13T00:00:00.000Z' };
  const lines = (first: string, fifth = 'five') => [first, 'two', 'three', 'four', fifth, ''].join('\n');
  const setup = async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-own-edits-'));
    const { tree } = featureWorktree(root, 'proj-93');
    const config = { env: { SWARMLOOP_ROOT: root, GITLAB_TOKEN: '', GITHUB_TOKEN: '' } } as unknown as AppConfig;
    const shared = join(tree, 'src', 'shared.ts');
    writeFileSync(shared, lines('one'));
    git(tree, ['add', '.']);
    git(tree, ['commit', '-m', 'shared']);
    // The host gets a commit the worktree of the parent does not have yet: a merged task changed line 1.
    writeFileSync(shared, lines('task one'));
    git(tree, ['commit', '-am', 'task']);
    git(tree, ['push', 'origin', branch]);
    const tip = git(tree, ['rev-parse', 'HEAD']);
    git(tree, ['reset', '--hard', 'HEAD~1']);
    const memory = memoryDocuments();
    const commit = (park = false, author: CommitAuthor | null = null) =>
      new SubtaskWorktrees(
        config,
        clock,
        memoryTips().tips,
        checkoutsOf(tree),
        undefined,
        memory.documents,
      ).commitOwnEdits(
        { key: 'proj-93' } as RunEntity,
        ['demo'],
        branch,
        async () => ({ message: () => 'own edits', author }),
        park,
      );
    return { tree, shared, tip, commit, journal: memory.journal };
  };

  it('leaves a clean parent tree as it is and reports nothing', async () => {
    const { tree, commit } = await setup();
    const head = git(tree, ['rev-parse', 'HEAD']);

    expect(await commit()).toEqual({ committed: null, conflict: null });
    expect(git(tree, ['rev-parse', 'HEAD'])).toBe(head);
  });

  it('commits edits to other lines on top of the feature branch and names the paths', async () => {
    const { tree, shared, tip, commit, journal } = await setup();
    writeFileSync(shared, lines('one', 'own five'));
    writeFileSync(join(tree, 'src', 'own.ts'), 'own\n');

    const result = await commit();

    expect(journal().demo?.checkpoint).toBe('completed');

    expect(result.conflict).toBeNull();
    expect(result.committed).toContain('src/shared.ts');
    expect(result.committed).toContain('src/own.ts');
    expect(git(tree, ['rev-parse', 'HEAD~1'])).toBe(tip);
    expect(git(tree, ['status', '--porcelain'])).toBe('');
  });

  it("commits the edits as the run's author and committer, also after they are replayed on the fetched branch", async () => {
    const { tree, shared, commit } = await setup();
    writeFileSync(shared, lines('one', 'own five'));
    const author = { name: 'Sam Starter', email: 'sam@users.noreply.example' };

    await commit(false, author);

    expect(git(tree, ['log', '-1', '--format=%an <%ae> %cn <%ce>'])).toBe(
      'Sam Starter <sam@users.noreply.example> Sam Starter <sam@users.noreply.example>',
    );
  });

  it('leaves conflicting edits uncommitted and names the file and both heads', async () => {
    const { tree, shared, tip, commit, journal } = await setup();
    const head = git(tree, ['rev-parse', 'HEAD']);
    writeFileSync(shared, lines('own one'));

    const result = await commit();

    expect(journal()).toEqual({});

    expect(result.committed).toBeNull();
    expect(result.conflict).toContain('src/shared.ts');
    expect(result.conflict).toContain(head);
    expect(result.conflict).toContain(tip);
    expect(result.conflict).not.toMatch(/CONFLICT|fatal:/);
    expect(result.conflict).not.toContain('resolve the files');
    expect(git(tree, ['rev-parse', 'HEAD'])).toBe(head);
    expect(git(tree, ['status', '--porcelain'])).toContain('src/shared.ts');
  });

  it('parks conflicting edits on top of the feature branch for the agent', async () => {
    const { tree, shared, tip, commit, journal } = await setup();
    writeFileSync(shared, lines('own one'));

    const result = await commit(true);

    expect(journal().demo?.checkpoint).toBe('conflict');
    expect(journal().demo?.ownBase).toBeTruthy();

    expect(result.conflict).toContain('src/shared.ts');
    expect(result.conflict).toContain('implement agent resolves');
    expect(existsSync(resolve(tree, git(tree, ['rev-parse', '--git-path', 'rebase-merge'])))).toBe(true);
    expect(git(tree, ['diff', '--name-only', '--diff-filter=U'])).toBe('src/shared.ts');
    expect(git(tree, ['rev-parse', 'HEAD'])).toBe(tip);
    expect(git(tree, ['rev-parse', 'refs/remotes/origin/feature/proj-93-ship-the-field'])).toBe(tip);
  });
});

describe('bringing a subtask worktree up to a feature branch that was rewritten', () => {
  const clock: Clock = { now: () => 0, iso: () => '2026-11-13T00:00:00.000Z' };

  it('commits the own edits of the parent on the new tip without the old commits of the branch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-own-edits-rewritten-'));
    const { tree, clone } = featureWorktree(root, 'proj-96');
    const config = { env: { SWARMLOOP_ROOT: root, GITLAB_TOKEN: '', GITHUB_TOKEN: '' } } as unknown as AppConfig;
    const branch = 'feature/proj-96-ship-the-field';
    const { oldTip, newTip } = rewriteEpicOnOrigin(tree, clone, branch);
    writeFileSync(join(tree, 'src', 'own.ts'), 'own\n');

    const result = await new SubtaskWorktrees(
      config,
      clock,
      memoryTips([oldTip]).tips,
      checkoutsOf(tree),
    ).commitOwnEdits(
      { key: 'proj-96' } as RunEntity,
      ['demo'],
      branch,
      async () => ({ message: () => 'own edits', author: null }),
      false,
    );

    expect(result.conflict).toBeNull();
    expect(git(tree, ['rev-parse', 'HEAD~1'])).toBe(newTip);
    expect(git(tree, ['diff', '--name-only', 'HEAD~1', 'HEAD'])).toBe('src/own.ts');
  });

  it('keeps a local commit of the parent that origin lacks, with its uncommitted edits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-own-edits-ahead-'));
    const { tree } = featureWorktree(root, 'proj-97');
    const config = { env: { SWARMLOOP_ROOT: root, GITLAB_TOKEN: '', GITHUB_TOKEN: '' } } as unknown as AppConfig;
    const branch = 'feature/proj-97-ship-the-field';
    git(tree, ['push', 'origin', `HEAD:refs/heads/${branch}`]);
    const remoteTip = git(tree, ['rev-parse', 'HEAD']);
    writeFileSync(join(tree, 'src', 'local.ts'), 'local\n');
    git(tree, ['add', '.']);
    git(tree, ['commit', '-m', 'local']);
    writeFileSync(join(tree, 'src', 'own.ts'), 'own\n');

    const result = await new SubtaskWorktrees(
      config,
      clock,
      memoryTips([remoteTip]).tips,
      checkoutsOf(tree),
    ).commitOwnEdits(
      { key: 'proj-97' } as RunEntity,
      ['demo'],
      branch,
      async () => ({ message: () => 'own edits', author: null }),
      false,
    );

    expect(result.conflict).toBeNull();
    expect(git(tree, ['rev-parse', 'HEAD~2'])).toBe(remoteTip);
    expect(git(tree, ['diff', '--name-only', 'HEAD~2', 'HEAD']).split('\n').sort()).toEqual([
      'src/local.ts',
      'src/own.ts',
    ]);
  });
});
