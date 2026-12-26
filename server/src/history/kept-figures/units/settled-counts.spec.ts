import { DataSource } from 'typeorm';
import type { BacklogRepository } from '../../backlog/backlog.repository';
import { NOW, seedBacklog, task, withBacklogs } from '../../backlog/backlog.repository.spec-helpers';
import { takeBackRun } from '../run-takeback';
import { refreshSettledCounts } from './settled-counts';

type Db = Parameters<Parameters<typeof withBacklogs>[0]>[1];

/** The kept counts of a scope: the merged and the skipped tasks, 0 and 0 for a scope that has no row. */
async function kept(db: Db, scope: string): Promise<[number, number]> {
  const [row] = await db.app
    .get(DataSource)
    .query<{ merged: number; skipped: number }[]>(
      `SELECT settled_merged AS merged, settled_skipped AS skipped FROM figure_totals WHERE scope = $1`,
      [scope],
    );
  return row ? [row.merged, row.skipped] : [0, 0];
}

async function milestone(backlogs: BacklogRepository, backlogId: number, number: number): Promise<number> {
  const saved = await backlogs.saveMilestone({
    backlogId,
    number,
    title: `M${number}`,
    goal: '',
    status: 'accepted',
    createdAt: NOW,
  });
  return saved.id as number;
}

describe('the settled counts of the tasks', () => {
  it('moves a count with a merge, a skip, a reopen, a move to another milestone and a deletion', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = await seedBacklog(backlogs);
      const backlogId = backlog.id as number;
      const first = await milestone(backlogs, backlogId, 1);
      const second = await milestone(backlogs, backlogId, 2);
      const saved = await backlogs.saveTask(task(backlogId, 'a', { milestoneId: first }));
      expect(await kept(db, `milestone:${first}`)).toEqual([0, 0]);

      const merged = await backlogs.saveTask({ ...saved, status: 'merged' });
      expect(await kept(db, `milestone:${first}`)).toEqual([1, 0]);

      // A task saved again in the same place sends no change.
      await backlogs.saveTask({ ...merged, title: 'Renamed' });
      expect(await kept(db, `milestone:${first}`)).toEqual([1, 0]);

      const skipped = await backlogs.saveTask({ ...merged, status: 'skipped' });
      expect(await kept(db, `milestone:${first}`)).toEqual([0, 1]);

      const moved = await backlogs.saveTask({ ...skipped, milestoneId: second });
      expect(await kept(db, `milestone:${first}`)).toEqual([0, 0]);
      expect(await kept(db, `milestone:${second}`)).toEqual([0, 1]);

      const loose = await backlogs.saveTask({ ...moved, milestoneId: null });
      expect(await kept(db, `milestone:${second}`)).toEqual([0, 0]);
      expect(await kept(db, `items:${backlogId}`)).toEqual([0, 1]);

      const reopened = await backlogs.saveTask({ ...loose, status: 'pending' });
      expect(await kept(db, `items:${backlogId}`)).toEqual([0, 0]);

      const done = await backlogs.saveTask({ ...reopened, status: 'merged' });
      expect(await kept(db, `items:${backlogId}`)).toEqual([1, 0]);
      await backlogs.deleteTask(done.id as number);
      expect(await kept(db, `items:${backlogId}`)).toEqual([0, 0]);
    }));

  it('moveSettledCounts takes several deleted tasks off their counts in one statement', () =>
    withBacklogs(async (backlogs, db) => {
      const backlogId = (await seedBacklog(backlogs)).id as number;
      const first = await milestone(backlogs, backlogId, 1);
      const second = await milestone(backlogs, backlogId, 2);
      const merged = await backlogs.saveTask({ ...task(backlogId, 'a', { milestoneId: first }), status: 'merged' });
      const skipped = await backlogs.saveTask({ ...task(backlogId, 'b', { milestoneId: first }), status: 'skipped' });
      const other = await backlogs.saveTask({ ...task(backlogId, 'c', { milestoneId: second }), status: 'merged' });
      expect(await kept(db, `milestone:${first}`)).toEqual([1, 1]);

      await backlogs.deleteTasks([merged.id as number, skipped.id as number]);

      expect(await kept(db, `milestone:${first}`)).toEqual([0, 0]);
      expect(await kept(db, `milestone:${second}`)).toEqual([1, 0]);
      expect((await backlogs.tasks(backlogId)).map((record) => record.id)).toEqual([other.id]);
    }));

  it('keeps a count with the status write in one transaction: a write that fails leaves both', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = await seedBacklog(backlogs);
      const backlogId = backlog.id as number;
      const id = await milestone(backlogs, backlogId, 1);
      const saved = await backlogs.saveTask(task(backlogId, 'a', { milestoneId: id }));
      await expect(
        backlogs.transaction(async (writers) => {
          await writers.saveTask({ ...saved, status: 'merged' });
          throw new Error('after the status write');
        }),
      ).rejects.toThrow('after the status write');
      expect(await kept(db, `milestone:${id}`)).toEqual([0, 0]);
      expect((await backlogs.tasks(backlogId))[0].status).not.toBe('merged');
    }));

  it('takes a count off with a run that is taken back, and works the same counts out again from the stored tasks', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = await seedBacklog(backlogs);
      const backlogId = backlog.id as number;
      const id = await milestone(backlogs, backlogId, 1);
      const saved = await backlogs.saveTask(task(backlogId, 'a', { milestoneId: id, status: 'merged' }));
      await backlogs.saveTask(task(backlogId, 'b', { milestoneId: id, status: 'skipped', key: 'b-1', position: 2 }));
      expect(await kept(db, `milestone:${id}`)).toEqual([1, 1]);

      const source = db.app.get(DataSource);
      await source.query(`UPDATE figure_totals SET settled_merged = 0, settled_skipped = 0`);
      await source.transaction((manager) => refreshSettledCounts(manager));
      expect(await kept(db, `milestone:${id}`)).toEqual([1, 1]);

      await source.transaction((manager) => takeBackRun(manager, saved.id as number));
      expect(await kept(db, `milestone:${id}`)).toEqual([0, 1]);
    }));
});
