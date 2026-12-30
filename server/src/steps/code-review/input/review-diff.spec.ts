import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import type { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { git, repoTemplate } from '../../../testing/git-fixture';
import { RepositoryAccess } from '../../shared/git-work/repository-access';
import { REVIEW_DIFF_PATH, reviewDiffSection, writeReviewDiff } from './review-diff';
import { repoMounts } from './review-input';

describe('review diff', () => {
  it('uses the branch diff when the worktree is clean', async () => {
    const repo = mainRepo('swarmloop-review-diff-clean-');
    git(repo, ['checkout', '-b', 'feature/field']);
    writeFileSync(join(repo, 'Field.php'), '<?php\n');
    commit(repo, 'field');

    const section = await reviewDiffSection([{ hostPath: repo, containerPath: '/work/app', readonly: true }]);

    expect(section.heading).toBe('Diff');
    expect(section.body).toContain(REVIEW_DIFF_PATH);
    expect(section.body).toContain('Clean worktree');
    expect(section.body).toContain('origin/main');
    expect(section.body).toContain('Field.php');
    expect(section.body).not.toContain('<?php');
    expect(section.patch).toContain('<?php');
  });

  it('names an empty diff when the branch has no change against its base', async () => {
    const repo = mainRepo('swarmloop-review-diff-empty-');
    git(repo, ['checkout', '-b', 'feature/nothing']);

    const section = await reviewDiffSection([{ hostPath: repo, containerPath: '/work/app', readonly: true }]);

    const sentence = 'The diff is empty: this branch has no change against its base.';
    expect(section.body).toContain(sentence);
    expect(section.patch).toContain(sentence);
    expect(section.body).not.toContain('Changed files:');
    expect(section.patch).not.toContain('Changed files:');
  });

  it('diffs a clean worktree against the branch the prompt names, not against the default branch', async () => {
    const repo = mainRepo('swarmloop-review-diff-named-');
    git(repo, ['checkout', '-b', 'feature/parent']);
    writeFileSync(join(repo, 'Sibling.php'), '<?php // other subtask\n');
    commit(repo, 'sibling');
    git(repo, ['push', '-u', 'origin', 'feature/parent']);
    git(repo, ['checkout', '-b', 'feature/parent-t1']);
    writeFileSync(join(repo, 'Own.php'), '<?php // this subtask\n');
    commit(repo, 'own');
    const mounts = [{ hostPath: repo, containerPath: '/work/app', readonly: true }];

    const named = await reviewDiffSection(mounts, [], 'task\nbranch: feature/parent\n');
    const fallback = await reviewDiffSection(mounts);

    expect(named.body).toContain('origin/feature/parent');
    expect(named.body).toContain('Own.php');
    expect(named.body).not.toContain('Sibling.php');
    expect(named.patch).not.toContain('other subtask');
    expect(fallback.body).toContain('Sibling.php');
  });

  it('reviews the replayed commits when the only leftover file is denied', async () => {
    const repo = mainRepo('swarmloop-review-diff-denied-');
    git(repo, ['checkout', '-b', 'feature/field']);
    writeFileSync(join(repo, 'Field.php'), '<?php\n');
    commit(repo, 'field');
    writeFileSync(join(repo, '.env'), 'TOKEN=secret\n');

    const section = await reviewDiffSection([{ hostPath: repo, containerPath: '/work/app', readonly: true }], ['.env']);

    expect(section.body).toContain('Clean worktree');
    expect(section.body).toContain('origin/main');
    expect(section.body).toContain('Field.php');
    expect(section.body).not.toContain('.env');
    expect(section.patch).toContain('<?php');
    expect(section.patch).not.toContain('TOKEN=secret');
  });

  it('omits a denied leftover when another file is also uncommitted', async () => {
    const repo = mainRepo('swarmloop-review-diff-denied-mixed-');
    writeFileSync(join(repo, 'README'), 'changed\n');
    writeFileSync(join(repo, '.env'), 'TOKEN=secret\n');

    const section = await reviewDiffSection([{ hostPath: repo, containerPath: '/work/app', readonly: true }], ['.env']);

    expect(section.body).toContain('Uncommitted changes against HEAD');
    expect(section.body).toContain('README');
    expect(section.body).not.toContain('.env');
    expect(section.patch).toContain('+changed');
    expect(section.patch).not.toContain('TOKEN=secret');
  });

  it('uses uncommitted changes when the worktree is dirty', async () => {
    const repo = mainRepo('swarmloop-review-diff-dirty-');
    writeFileSync(join(repo, 'README'), 'changed\n');
    writeFileSync(join(repo, 'New.php'), '<?php\n');

    const section = await reviewDiffSection([{ hostPath: repo, containerPath: '/work/app', readonly: true }]);

    expect(section.body).toContain('Uncommitted changes against HEAD');
    expect(section.body).toContain('README');
    expect(section.body).toContain('New.php');
    expect(section.body).not.toContain('+changed');
    expect(section.patch).toContain('+changed');
    expect(section.patch).toContain('New.php');
    expect(section.body).not.toContain('Clean worktree');
  });

  it('keeps a large document in the diff file and names it in the prompt', async () => {
    const repo = mainRepo('swarmloop-review-diff-large-');
    git(repo, ['checkout', '-b', 'feature/field']);
    mkdirSync(join(repo, 'lib'));
    mkdirSync(join(repo, 'docs'));
    writeFileSync(join(repo, 'lib', 'Field.php'), '<?php\necho 1;\n');
    writeFileSync(join(repo, 'docs', 'plan.md'), 'plan '.repeat(20_000));
    commit(repo, 'field');

    const section = await reviewDiffSection([{ hostPath: repo, containerPath: '/work/app', readonly: true }]);
    const file = writeReviewDiff(dirname(repo), 'PROJ-1', section.patch);

    expect(section.body).toContain('lib/Field.php');
    expect(section.body).toContain('docs/plan.md');
    expect(section.body).not.toContain('echo 1');
    expect(section.body).not.toContain('plan '.repeat(50));
    expect(readFileSync(file, 'utf8')).toContain('echo 1');
    expect(readFileSync(file, 'utf8')).toContain('plan '.repeat(50));
  });

  it('names a test file and keeps its body in the diff file', async () => {
    const repo = mainRepo('swarmloop-review-diff-test-');
    git(repo, ['checkout', '-b', 'feature/field']);
    mkdirSync(join(repo, 'lib'));
    mkdirSync(join(repo, 'tests'));
    writeFileSync(join(repo, 'lib', 'Field.php'), '<?php\necho 1;\n');
    writeFileSync(join(repo, 'tests', 'FieldTest.php'), '<?php\nTESTBODY\n');
    commit(repo, 'field');

    const section = await reviewDiffSection([{ hostPath: repo, containerPath: '/work/app', readonly: true }]);
    const file = writeReviewDiff(dirname(repo), 'PROJ-1', section.patch);

    expect(section.body).toContain('lib/Field.php');
    expect(section.body).toContain('tests/FieldTest.php');
    expect(section.body).not.toContain('TESTBODY');
    expect(readFileSync(file, 'utf8')).toContain('TESTBODY');
    expect(readFileSync(file, 'utf8')).toContain('echo 1');
  });

  it('keeps every source file in the diff file', async () => {
    const repo = mainRepo('swarmloop-review-diff-cap-');
    git(repo, ['checkout', '-b', 'feature/field']);
    mkdirSync(join(repo, 'lib'));
    writeFileSync(join(repo, 'lib', 'a.php'), `alpha-marker\n${'A'.repeat(30_000)}`);
    writeFileSync(join(repo, 'lib', 'b.php'), `bravo-marker\n${'B'.repeat(30_000)}`);
    writeFileSync(join(repo, 'lib', 'c.php'), `charlie-marker\n${'C'.repeat(30_000)}`);
    commit(repo, 'field');

    const section = await reviewDiffSection([{ hostPath: repo, containerPath: '/work/app', readonly: true }]);
    const file = writeReviewDiff(dirname(repo), 'PROJ-1', section.patch);
    const stored = readFileSync(file, 'utf8');

    expect(section.body).toContain('lib/a.php');
    expect(section.body).toContain('lib/b.php');
    expect(section.body).toContain('lib/c.php');
    expect(section.body).not.toContain('alpha-marker');
    expect(section.body).not.toContain('charlie-marker');
    expect(stored).toContain('alpha-marker');
    expect(stored).toContain('bravo-marker');
    expect(stored).toContain('charlie-marker');
  });

  it('reviews the commits, the uncommitted edits and the new files together', async () => {
    const repo = featureRepo('swarmloop-review-diff-whole-');
    writeFileSync(join(repo, 'behavior.ts'), 'export const SECURITY = 1;\n');
    commit(repo, 'behavior');
    writeFileSync(join(repo, 'README'), 'changed\n');
    writeFileSync(join(repo, 'Extra.php'), '<?php // extra\n');

    const section = await reviewDiffSection([{ hostPath: repo, containerPath: '/work/app', readonly: true }]);

    expect(section.body).toContain('origin/main');
    expect(section.body).toContain('behavior.ts');
    expect(section.body).toContain('README');
    expect(section.body).toContain('Extra.php');
    expect(section.body).not.toContain('SECURITY = 1');
    expect(section.body).not.toContain('+changed');
    expect(section.patch).toContain('SECURITY = 1');
    expect(section.patch).toContain('+changed');
    expect(section.patch).toContain('// extra');
  });

  it('names the changed files: committed, uncommitted and untracked against the base', async () => {
    const repo = featureRepo('swarmloop-review-diff-files-');
    writeFileSync(join(repo, 'behavior.ts'), 'export const SECURITY = 1;\n');
    commit(repo, 'behavior');
    writeFileSync(join(repo, 'README'), 'changed\n');
    writeFileSync(join(repo, 'Extra.php'), '<?php // extra\n');

    const section = await reviewDiffSection([{ hostPath: repo, containerPath: '/work/app', readonly: true }]);

    expect([...section.files].sort()).toEqual(['Extra.php', 'README', 'behavior.ts']);
  });

  it('prefixes each file with its repository when there are several, and names none for a non-checkout', async () => {
    const one = featureRepo('swarmloop-review-diff-files-one-');
    writeFileSync(join(one, 'One.php'), '<?php\n');
    commit(one, 'one');
    const plain = mkdtempSync(join(tmpdir(), 'swarmloop-review-diff-plain-'));

    const section = await reviewDiffSection([
      { hostPath: one, containerPath: '/work/app', readonly: true },
      { hostPath: plain, containerPath: '/work/docs', readonly: true },
    ]);

    expect(section.files).toEqual(['app/One.php']);
  });

  it('reviews an epic parent with its merged subtasks and its own edit', async () => {
    const repo = featureRepo('swarmloop-review-diff-epic-', 'feature/epic');
    for (const [branch, file] of [
      ['feature/epic-t1', 'One.php'],
      ['feature/epic-t2', 'Two.php'],
    ]) {
      git(repo, ['checkout', '-b', branch, 'feature/epic']);
      writeFileSync(join(repo, file), `<?php // ${file}\n`);
      commit(repo, file);
      git(repo, ['checkout', 'feature/epic']);
      git(repo, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'merge', '--no-ff', branch, '-m', branch]);
    }
    writeFileSync(join(repo, 'README'), 'parent edit\n');

    const section = await reviewDiffSection([{ hostPath: repo, containerPath: '/work/app', readonly: true }]);

    for (const name of ['One.php', 'Two.php', 'README']) {
      expect(section.body).toContain(name);
    }
    expect(section.patch).toContain('// One.php');
    expect(section.patch).toContain('// Two.php');
    expect(section.patch).toContain('+parent edit');
  });

  it('gives a clean worktree the same diff as the branch diff', async () => {
    const repo = featureRepo('swarmloop-review-diff-same-');
    writeFileSync(join(repo, 'Field.php'), '<?php\n');
    commit(repo, 'field');
    const log = git(repo, ['log', '--oneline', 'origin/main...HEAD']);
    const diff = git(repo, ['diff', 'origin/main...HEAD']);

    const section = await reviewDiffSection([{ hostPath: repo, containerPath: '/work/app', readonly: true }]);

    expect(section.patch).toBe(
      `## app\nClean worktree. Commits on HEAD that are not in origin/main.\n${log}\n\n${diff}\n`,
    );
  });

  it('leaves a read-only copy out of the review diff, and the copy stays writable', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-review-diff-access-'));
    const worktrees = join(root, 'worktrees', 'PROJ-1');
    const written = mainTemplate(worktrees, 'api').clone;
    const copy = mainTemplate(worktrees, 'web').clone;
    writeFileSync(join(written, 'Own.php'), '<?php // written\n');
    writeFileSync(join(copy, 'README'), 'edited in the copy\n');
    writeFileSync(join(copy, 'Copy.php'), '<?php // copy\n');
    mkdirSync(join(copy, 'installed'));
    writeFileSync(join(copy, 'installed', 'pkg.txt'), 'installed\n');
    const access = new RepositoryAccess({ readOnlyOfRun: async () => ['web'] } as unknown as BacklogRepository);
    const run = { id: 1, key: 'PROJ-1', parentRunId: null, targetPath: null };

    const mounts = await repoMounts(access, run, root, ['api', 'web']);
    const section = await reviewDiffSection(mounts);

    expect(mounts.map((mount) => [mount.containerPath, mount.readonly ?? false])).toEqual([
      ['/work/api', true],
      ['/work/web', false],
    ]);
    expect(section.files).toEqual(['api/Own.php']);
    expect(section.patch).toContain('// written');
    expect(section.patch).not.toContain('edited in the copy');
    expect(section.patch).not.toContain('// copy');
    expect(section.patch).not.toContain('installed/pkg.txt');
  });

  it('changes the review patch when only a commit of the branch changes', async () => {
    const repo = featureRepo('swarmloop-review-diff-amend-');
    writeFileSync(join(repo, 'behavior.ts'), 'export const SECURITY = 1;\n');
    commit(repo, 'behavior');
    writeFileSync(join(repo, 'README'), 'changed\n');
    const mounts = [{ hostPath: repo, containerPath: '/work/app', readonly: true }];
    const first = await reviewDiffSection(mounts);

    writeFileSync(join(repo, 'behavior.ts'), 'export const SECURITY = 2;\n');
    git(repo, ['add', 'behavior.ts']);
    git(repo, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '--amend', '--no-edit']);
    const second = await reviewDiffSection(mounts);

    expect(second.patch).not.toBe(first.patch);
    expect(second.patch).toContain('SECURITY = 2');
  });
});

/** A checkout on a feature branch off a pushed main. */
function featureRepo(prefix: string, branch = 'feature/field'): string {
  const repo = mainRepo(prefix);
  git(repo, ['checkout', '-b', branch]);
  return repo;
}

const AUTHOR = ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev'];

const mainTemplate = repoTemplate(({ clone }) => {
  writeFileSync(join(clone, 'README'), 'base\n');
  commit(clone, 'base');
});

/** A checkout of a pushed main, copied from a template built once per file, with origin on its own copy of the bare repository. */
function mainRepo(prefix: string): string {
  return mainTemplate(mkdtempSync(join(tmpdir(), prefix)), 'app').clone;
}

function commit(repo: string, message: string): void {
  git(repo, ['add', '-A']);
  git(repo, [...AUTHOR, 'commit', '-m', message]);
}
