import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { git, repoTemplate } from '../testing/git-fixture';
import { mergeConflicts, worktreeConflicts } from './merge-tree';

const withOrigin = repoTemplate(({ clone }) => {
  git(clone, ['config', 'user.email', 'dev@example.com']);
  git(clone, ['config', 'user.name', 'Dev']);
  writeFileSync(join(clone, 'a.txt'), 'one\n');
  git(clone, ['add', 'a.txt']);
  git(clone, ['commit', '-m', 'base']);
});

describe('merge conflicts of a worktree', () => {
  let root: string;
  let clone: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'swarmloop-merge-tree-'));
    ({ clone } = withOrigin(root, 'app'));
    git(clone, ['config', 'user.email', 'dev@example.com']);
    git(clone, ['config', 'user.name', 'Dev']);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** Origin's main gains a commit that sets `file`; the clone's own main stays where it was, so the clone is behind. */
  function moveTarget(file: string): void {
    const mover = join(root, 'mover');
    git(root, ['clone', '--quiet', '--branch', 'main', git(clone, ['remote', 'get-url', 'origin']), mover]);
    git(mover, ['config', 'user.email', 'dev@example.com']);
    git(mover, ['config', 'user.name', 'Dev']);
    writeFileSync(join(mover, file), 'moved\n');
    git(mover, ['add', file]);
    git(mover, ['commit', '-m', `move ${file}`]);
    git(mover, ['push', 'origin', 'main']);
    git(clone, ['fetch', 'origin']);
  }

  it('names the file an uncommitted change conflicts in with the target', async () => {
    moveTarget('a.txt');
    writeFileSync(join(clone, 'a.txt'), 'edited here\n');

    expect(await worktreeConflicts(clone, 'origin/main')).toEqual(['a.txt']);
  });

  it('gives none for a head that is only behind its target', async () => {
    moveTarget('b.txt');
    writeFileSync(join(clone, 'a.txt'), 'edited here\n');

    expect(await worktreeConflicts(clone, 'origin/main')).toEqual([]);
  });

  it('names the file a committed change conflicts in', async () => {
    moveTarget('a.txt');
    writeFileSync(join(clone, 'a.txt'), 'committed here\n');
    git(clone, ['commit', '-am', 'edit a']);

    expect(await worktreeConflicts(clone, 'origin/main')).toEqual(['a.txt']);
    expect(await mergeConflicts(clone, 'origin/main')).toEqual(['a.txt']);
  });
});
