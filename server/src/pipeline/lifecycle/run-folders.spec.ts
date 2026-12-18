import 'reflect-metadata';

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { boot, git, repoWithMain } from '../../steps/prepare/prepare.step.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { watchRunReads } from '../../testing/run-reads.spec-helpers';
import { RunFolders } from './run-folders';

describe('run folders', () => {
  it('removes a dirty worktree and leaves the checkout branch', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-remove-'));
    const swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    const clone = repoWithMain(parent, 'demo');
    const tree = join(swarm, 'worktrees', 'PROJ-70', 'demo');
    mkdirSync(join(tree, '..'), { recursive: true });
    git(clone, ['worktree', 'add', '-b', 'feature/PROJ-70-ship', tree, 'main']);
    writeFileSync(join(tree, 'dirty.txt'), 'dirty\n');
    const run = join(swarm, 'data', 'runs', 'PROJ-70');
    mkdirSync(join(run, 'agent-state', 'implement'), { recursive: true });
    mkdirSync(join(run, 'logs'), { recursive: true });
    for (const folder of ['attachments', 'images']) {
      mkdirSync(join(run, folder), { recursive: true });
      writeFileSync(join(run, folder, 'kept.png'), 'png\n');
    }
    const app = await boot(swarm, '..');
    try {
      await app.get(RunFolders).remove('PROJ-70');
      expect(existsSync(join(run, 'agent-state'))).toBe(false);
      expect(existsSync(join(run, 'logs'))).toBe(true);
      expect(existsSync(join(run, 'attachments', 'kept.png'))).toBe(true);
      expect(existsSync(join(run, 'images', 'kept.png'))).toBe(true);
      expect(existsSync(tree)).toBe(false);
      expect(existsSync(join(swarm, 'worktrees', 'PROJ-70'))).toBe(false);
      expect(existsSync(join(clone, 'README'))).toBe(true);
      expect(git(clone, ['branch', '--list', 'feature/PROJ-70-ship'])).toBe('feature/PROJ-70-ship');
      expect(git(clone, ['worktree', 'list'])).not.toContain(tree);
    } finally {
      await app.close();
    }
  });

  it('deletes a worktree when the checkout is already gone', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-remove-missing-'));
    const swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    const clone = repoWithMain(parent, 'demo');
    const tree = join(swarm, 'worktrees', 'PROJ-71', 'demo');
    mkdirSync(join(tree, '..'), { recursive: true });
    git(clone, ['worktree', 'add', '--detach', tree, 'main']);
    rmSync(clone, { recursive: true, force: true });
    const app = await boot(swarm, '..');
    try {
      await app.get(RunFolders).remove('PROJ-71');
      expect(existsSync(join(swarm, 'worktrees', 'PROJ-71'))).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('removes the /tmp folder of a missing run, keeps one of an existing run and reads only the runs its folders name', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'swarmloop-prepare-left-tmp-'));
    const swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    const app = await boot(swarm, '..');
    try {
      const runs = app.get(RunRepository);
      for (const key of ['LIVE-1', 'OTHER-1', 'OTHER-2', 'OTHER-3']) await runs.openWaiting(key, '/target');
      const tmp = (key: string) => join(swarm, 'worktrees', '.tmp', key);
      for (const key of ['LIVE-1', 'GONE-1']) mkdirSync(tmp(key), { recursive: true });
      const readKeys = watchRunReads(runs);

      await app.get(RunFolders).removeLeftTmp();

      expect([existsSync(tmp('LIVE-1')), existsSync(tmp('GONE-1'))]).toEqual([true, false]);
      expect(await readKeys()).toEqual(['LIVE-1']);
    } finally {
      jest.restoreAllMocks();
      await app.close();
    }
  });
});
