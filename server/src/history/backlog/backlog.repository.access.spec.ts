import { DataSource } from 'typeorm';
import { ReadOnlyRepositories1803400000000 } from '../migrations/postgres/1803400000000-read-only-repositories';
import { RunEntity } from '../entities';
import { RunRepository } from '../runs/run.repository';
import { seedBacklog, startRun, task, withBacklogs } from './backlog.repository.spec-helpers';
import type { BacklogRecord } from './writers';

describe('BacklogRepository read-only repositories', () => {
  it('round-trips the names of the read-only repositories', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      const marked = await backlogs.saveBacklog({ ...backlog, readOnly: ['server'] });

      expect(marked.readOnly).toEqual(['server']);
      expect(await backlogs.findBacklog('swarmloop')).toMatchObject({ readOnly: ['server'] });
    }));

  it('stores no read-only names when the field is left out', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);

      expect(backlog.readOnly).toEqual([]);
      expect(await backlogs.findBacklog('swarmloop')).toMatchObject({ readOnly: [] });
    }));

  it('keeps the names through a pause and an added repository, which write the whole record', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      await backlogs.saveBacklog({ ...backlog, readOnly: ['server'] });
      const stored = (await backlogs.findBacklog('swarmloop')) as BacklogRecord;

      await backlogs.saveBacklog({ ...stored, paused: false });
      const paused = (await backlogs.findBacklog('swarmloop')) as BacklogRecord;
      await backlogs.saveBacklog({ ...paused, repositories: [...paused.repositories, 'docs'] });

      expect(await backlogs.findBacklog('swarmloop')).toMatchObject({
        paused: false,
        repositories: ['web', 'server', 'docs'],
        readOnly: ['server'],
      });
    }));

  it('gives [] to a backlog stored before the column, after the migration runs down and up', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = await seedBacklog(backlogs);
      await backlogs.saveBacklog({ ...backlog, readOnly: ['server'] });
      const runner = db.app.get(DataSource).createQueryRunner();
      try {
        const migration = new ReadOnlyRepositories1803400000000();
        await migration.down(runner);
        await migration.up(runner);
      } finally {
        await runner.release();
      }

      expect(await backlogs.findBacklog('swarmloop')).toMatchObject({ readOnly: [] });
    }));

  it('reads the names of a task run, of its part through its epic, and none for a run outside a backlog', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = await seedBacklog(backlogs);
      await backlogs.saveBacklog({ ...backlog, readOnly: ['server'] });
      await backlogs.saveTask(task(backlog.id as number, 'b'));
      await startRun(db, 'b-1');
      const epic = (await db.app.get(RunRepository).findRun('b-1')) as RunEntity;
      const manager = db.app.get(DataSource).manager;
      const copy = (key: string, parentRunId: number | null): Promise<RunEntity> =>
        manager.save(RunEntity, { ...epic, id: undefined, key, backlogId: null, taskId: null, parentRunId });
      const part = await copy('part-1', epic.id);
      const outside = await copy('free-1', null);

      expect(await backlogs.readOnlyOfRun(epic)).toEqual(['server']);
      expect(await backlogs.readOnlyOfRun(part)).toEqual(['server']);
      expect(await backlogs.readOnlyOfRun(outside)).toEqual([]);
    }));
});
