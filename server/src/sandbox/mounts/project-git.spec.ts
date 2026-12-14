import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { makeRepo, runGit } from '../../git/repo.spec-helpers';
import { clearGitFaults, distrustGit } from '../../testing/git-fault.spec-helpers';
import { gitOutput } from '../../testing/git-fixture';
import { projectGitMount, projectGitMounts } from './project-git';

import type * as GitFault from '../../testing/git-fault.spec-helpers';

jest.mock('child_process', () =>
  jest.requireActual<typeof GitFault>('../../testing/git-fault.spec-helpers').faultyChildProcess(),
);

describe('portable project Git metadata', () => {
  it('lets checks read a linked worktree without exposing host config or mutable Git state', async () => {
    const source = makeRepo({ 'test.py': 'print(1)\n' });
    runGit(source, ['config', 'http.extraheader', 'Authorization: secret']);
    runGit(source, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    const directory = mkdtempSync(join(tmpdir(), 'swarmloop-project-git-'));
    const tree = join(directory, 'worktree');
    runGit(source, ['worktree', 'add', '--detach', tree]);
    const mounts = await projectGitMount({ hostPath: tree, containerPath: '/work/app' }, directory);
    const [mount, objects, pointer] = mounts;
    expect(mounts).toHaveLength(3);
    expect(mounts.every((item) => item.readonly === true)).toBe(true);
    expect(objects).toEqual({
      hostPath: join(realpathSync(source), '.git', 'objects'),
      containerPath: `${mount.containerPath}/objects`,
      readonly: true,
    });
    expect(pointer).toMatchObject({ containerPath: '/work/app/.git', readonly: true });
    expect(readFileSync(pointer.hostPath, 'utf8')).toBe(`gitdir: ${mount.containerPath}\n`);
    expect(statSync(mount.hostPath).mode & 0o777).toBe(0o755);
    expect(readdirSync(mount.hostPath).sort()).toEqual(
      ['HEAD', 'config', 'index', 'objects', 'packed-refs', 'refs', 'worktree-link'].sort(),
    );
    expect(readdirSync(join(mount.hostPath, 'objects'))).toEqual([]);
    expect(readFileSync(join(mount.hostPath, 'HEAD'), 'utf8')).toBe(
      readFileSync(join(source, '.git', 'worktrees', basename(tree), 'HEAD'), 'utf8'),
    );
    const config = readFileSync(join(mount.hostPath, 'config'), 'utf8');
    expect(config).not.toContain('secret');
    expect(config).not.toContain(source);
    expect(existsSync(join(mount.hostPath, 'objects/info/alternates'))).toBe(false);
    expect(gitOutput(tree, ['--git-dir', mount.hostPath, '--work-tree', tree, 'ls-files'])).toBe('test.py\n');
    expect(gitOutput(tree, ['--git-dir', mount.hostPath, '--work-tree', tree, 'rev-parse', 'origin/main'])).toBe(
      runGit(source, ['rev-parse', 'HEAD']),
    );
    expect(runGit(source, ['config', 'http.extraheader']).trim()).toBe('Authorization: secret');
  });

  it('mounts the objects of a checkout whose .git is a directory at its own .git/objects', async () => {
    const source = makeRepo({ 'test.py': 'print(1)\n' });
    const directory = mkdtempSync(join(tmpdir(), 'swarmloop-project-git-'));
    const mounts = await projectGitMount({ hostPath: source, containerPath: '/work/app' }, directory);
    expect(mounts).toEqual([
      { hostPath: expect.stringContaining(join(directory, 'git-')), containerPath: '/work/app/.git', readonly: true },
      {
        hostPath: join(realpathSync(source), '.git', 'objects'),
        containerPath: '/work/app/.git/objects',
        readonly: true,
      },
    ]);
  });

  it('leaves non-Git project directories alone', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'swarmloop-project-no-git-'));
    expect(await projectGitMount({ hostPath: directory, containerPath: '/work' }, directory)).toEqual([]);
  });

  describe('a checkout the server user does not own', () => {
    let root: string;
    let saved: string | undefined;

    beforeEach(() => {
      saved = process.env.SWARMLOOP_ROOT;
      root = realpathSync(mkdtempSync(join(tmpdir(), 'swarmloop-root-')));
      process.env.SWARMLOOP_ROOT = root;
    });

    afterEach(() => {
      clearGitFaults();
      if (saved === undefined) {
        delete process.env.SWARMLOOP_ROOT;
      } else {
        process.env.SWARMLOOP_ROOT = saved;
      }
      rmSync(root, { recursive: true, force: true });
    });

    function worktreeAt(parent: string): string {
      const source = makeRepo({ 'test.py': 'print(1)\n' });
      const tree = join(parent, 'PROJ-1', 'app');
      mkdirSync(join(parent, 'PROJ-1'), { recursive: true });
      runGit(source, ['worktree', 'add', '--detach', tree]);
      return tree;
    }

    it('is read when it is under the roots', async () => {
      const tree = worktreeAt(join(root, 'worktrees'));
      distrustGit(join(root, 'worktrees'));

      const mounts = await projectGitMount({ hostPath: tree, containerPath: '/work/app' }, root);

      expect(gitOutput(tree, ['--git-dir', mounts[0].hostPath, 'ls-files'])).toBe('test.py\n');
    });

    it('lists the folders it wrote as the only ones to remove', async () => {
      const tree = worktreeAt(join(root, 'worktrees'));

      const made = await projectGitMounts([{ hostPath: tree, containerPath: '/work/app' }], join(root, 'git-metadata'));

      expect(made.owned).toEqual([made.mounts[0].hostPath]);
      expect(made.mounts.map((mount) => mount.containerPath)).toEqual([
        made.mounts[0].containerPath,
        `${made.mounts[0].containerPath}/objects`,
        '/work/app/.git',
      ]);
    });

    it('removes the folders it wrote when a later mount fails', async () => {
      const inside = worktreeAt(join(root, 'worktrees'));
      const outside = worktreeAt(join(root, 'elsewhere'));
      distrustGit(join(root, 'elsewhere'));
      const folder = join(root, 'git-metadata');

      await expect(
        projectGitMounts(
          [
            { hostPath: inside, containerPath: '/work/a' },
            { hostPath: outside, containerPath: '/work/b' },
          ],
          folder,
        ),
      ).rejects.toThrow('dubious ownership');

      expect(readdirSync(folder)).toEqual([]);
    });

    it('is refused when it is outside the roots', async () => {
      const tree = worktreeAt(join(root, 'elsewhere'));
      distrustGit(join(root, 'elsewhere'));

      await expect(projectGitMount({ hostPath: tree, containerPath: '/work/app' }, root)).rejects.toThrow(
        'dubious ownership',
      );
    });
  });
});
