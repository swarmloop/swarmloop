import { existsSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import type { AppConfig } from '../../config/env/env';
import type { Clock } from '../../core/clock';
import type { RunEntity } from '../../history/entities';
import * as fetchModule from '../../git/rebase/fetch';
import { git as runGit } from '../../git/git';
import { withWorktree } from '../../git/worktree-lock';
import { featureWorktree, git } from '../../testing/runs.spec-helpers';
import { storedOrigin } from '../../testing/stored-origins.spec-helpers';
import type { CheckoutRepository } from '../../history/accounts/checkout.repository';
import type { BaseTips } from '../../steps/shared/prompts/base-tips';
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
    const commit = (park = false) =>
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
        async () => ({ message: () => 'own edits', author: null }),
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

describe('asking a subtask worktree for the tip while another operation holds it', () => {
  const branch = 'feature/proj-94-ship-the-field';
  const clock: Clock = { now: () => 0, iso: () => '2026-11-13T00:00:00.000Z' };

  it('starts the fetch only after the holder ends, and then finds the worktree on top', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-behind-tip-'));
    const { tree } = featureWorktree(root, 'proj-94');
    const config = { env: { SWARMLOOP_ROOT: root, GITLAB_TOKEN: '', GITHUB_TOKEN: '' } } as unknown as AppConfig;
    writeFileSync(join(tree, 'src', 'a.ts'), 'a\n');
    git(tree, ['add', '.']);
    git(tree, ['commit', '-m', 'a']);
    git(tree, ['push', 'origin', branch]);
    const tip = git(tree, ['rev-parse', 'HEAD']);
    git(tree, ['reset', '--hard', 'HEAD~1']);
    const order: string[] = [];
    const fetched = fetchModule.fetchBranch.bind(fetchModule);
    jest.spyOn(fetchModule, 'fetchBranch').mockImplementation((...args) => {
      order.push('fetch-start');
      return fetched(...args);
    });
    const run = { key: 'proj-94' } as RunEntity;
    let entered: () => void = () => undefined;
    const inside = new Promise<void>((resolve) => (entered = resolve));

    // The hold stands in for a rebase; the caller is another async context, so it must wait.
    const hold = withWorktree(tree, async () => {
      entered();
      await runGit(['-C', tree, 'reset', '--hard', tip]);
      order.push('rebase-end');
    });
    await inside;
    const behind = new SubtaskWorktrees(config, clock, memoryTips().tips, checkoutsOf(tree)).behindTip(
      run,
      run,
      ['demo'],
      branch,
    );
    await hold;

    expect(await behind).toBeNull();
    expect(order).toEqual(['rebase-end', 'fetch-start']);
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
