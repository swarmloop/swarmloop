import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { mountsForStep } from '../../../git/repo-names';
import type { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { seedBacklog, startRun, task, withBacklogs } from '../../../history/backlog/backlog.repository.spec-helpers';
import type { BacklogRecord } from '../../../history/backlog/writers';
import type { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { RunRepository } from '../../../history/runs/run.repository';
import { reportOf } from '../../../testing/query-count.spec-helpers';
import { RepositoryAccess, writtenMounts } from './repository-access';

type Database = Awaited<ReturnType<typeof repositoryDatabase>>;

/** A backlog that marks `readOnly`, and the task run `b-1` of it, which the reader gets as its run. */
async function backlogWithRun(backlogs: BacklogRepository, db: Database, readOnly: string[]) {
  const backlog = await seedBacklog(backlogs);
  await backlogs.saveBacklog({ ...backlog, readOnly });
  await backlogs.saveTask(task(backlog.id as number, 'b'));
  await startRun(db, 'b-1');
  return (await db.app.get(RunRepository).findRun('b-1'))!;
}

/** A run folder with one worktree folder for each name. */
function worktreesOf(names: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'repository-access-'));
  for (const name of names) mkdirSync(join(root, 'worktrees', 'b-1', name), { recursive: true });
  return root;
}

describe('RepositoryAccess', () => {
  it('marks only the read-only repositories as scratch copies, and keeps the written ones', () =>
    withBacklogs(async (backlogs, db) => {
      const run = await backlogWithRun(backlogs, db, ['server']);
      const root = worktreesOf(['web', 'server']);
      try {
        const mounts = await new RepositoryAccess(backlogs).mounts(run, root, 'b-1', ['web', 'server'], null);

        expect(mounts.map((mount) => [mount.containerPath, mount.scratch ?? false])).toEqual([
          ['/work/server', true],
          ['/work/web', false],
        ]);
        expect(writtenMounts(mounts).map((mount) => mount.containerPath)).toEqual(['/work/web']);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }));

  it('marks the lone repository of a run, which sits at /work, as a scratch copy', () =>
    withBacklogs(async (backlogs, db) => {
      const run = await backlogWithRun(backlogs, db, ['b-1']);
      const root = mkdtempSync(join(tmpdir(), 'repository-access-'));
      mkdirSync(join(root, 'worktrees', 'b-1'), { recursive: true });
      try {
        const mounts = await new RepositoryAccess(backlogs).mounts(run, root, 'b-1', ['b-1'], null);

        expect(mounts).toEqual([{ hostPath: join(root, 'worktrees', 'b-1'), containerPath: '/work', scratch: true }]);
        expect(writtenMounts(mounts)).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }));

  it('gives the mounts of the step and every name as written when nothing is marked', () =>
    withBacklogs(async (backlogs, db) => {
      const run = await backlogWithRun(backlogs, db, []);
      const root = worktreesOf(['web', 'server']);
      const names = ['web', 'server'];
      try {
        const access = new RepositoryAccess(backlogs);

        expect(await access.mounts(run, root, 'b-1', names, null)).toEqual(mountsForStep(root, 'b-1', names, null));
        expect(await access.written(run, names)).toEqual(names);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }));

  it('keeps a target path as it is, since a target path is no repository', () =>
    withBacklogs(async (backlogs, db) => {
      const run = await backlogWithRun(backlogs, db, ['server']);
      const root = worktreesOf(['web', 'server']);
      try {
        const access = new RepositoryAccess(backlogs);

        expect(await access.mounts(run, root, 'b-1', ['web', 'server'], '/tmp/target')).toEqual([
          { hostPath: '/tmp/target', containerPath: '/work' },
        ]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }));

  it('sends one query for two reads inside one operation', () =>
    withBacklogs(async (backlogs, db) => {
      const run = await backlogWithRun(backlogs, db, ['server']);
      const access = new RepositoryAccess(backlogs);

      const { result, report } = await reportOf({ kind: 'step', name: 'read access' }, async () => {
        const readOnly = await access.readOnly(run);
        return access.written(run, ['web', 'server']).then((written) => [readOnly, written]);
      });

      expect(result).toEqual([['server'], ['web']]);
      expect(report.statements).toHaveLength(1);
    }));

  it('reads which of the given names are read only, and leaves out a marked name the run does not have', () =>
    withBacklogs(async (backlogs, db) => {
      const run = await backlogWithRun(backlogs, db, ['server', 'billing']);

      expect(await new RepositoryAccess(backlogs).readOnlyAmong(run, ['web', 'server'])).toEqual(['server']);
    }));

  it('reads the access again outside an operation and sees a change', () =>
    withBacklogs(async (backlogs, db) => {
      const run = await backlogWithRun(backlogs, db, ['server']);
      const access = new RepositoryAccess(backlogs);
      expect(await access.readOnly(run)).toEqual(['server']);

      const current = (await backlogs.findBacklog('swarmloop')) as BacklogRecord;
      await backlogs.saveBacklog({ ...current, readOnly: [] });

      expect(await access.readOnly(run)).toEqual([]);
    }));
});
