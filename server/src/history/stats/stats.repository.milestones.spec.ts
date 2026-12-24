import { DataSource } from 'typeorm';
import { RunEntity } from '../entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import { BacklogRepository } from '../backlog/backlog.repository';
import { RunRepository } from '../runs/run.repository';
import { writeRunState } from '../run-state';
import { activeMilestonesOf } from './milestone-tasks';
import { StatsRepository } from './stats.repository';
import { milestone, saveBacklog, seedActiveMilestone, task } from './stats.repository.spec-helpers';

describe('StatsRepository: the tasks of the milestones', () => {
  it("reads each backlog's active milestone with its tasks, planned ones with their run key, and the tasks of no other milestone", async () => {
    const db = await repositoryDatabase();
    try {
      const backlogs = db.app.get(BacklogRepository);
      const shop = (await saveBacklog(backlogs, 'shop')).id as number;
      const empty = (await saveBacklog(backlogs, 'empty')).id as number;
      const active = (await backlogs.saveMilestone(milestone(shop, 1, 'active'))).id as number;
      const queued = (await backlogs.saveMilestone(milestone(shop, 2, 'queued'))).id as number;
      await backlogs.saveMilestone(milestone(empty, 1, 'queued'));
      const inMilestone = { milestoneId: active, depends: [] as string[] };
      await backlogs.saveTask(task(shop, 'first', { ...inMilestone, position: 1 }));
      await backlogs.saveTask(task(shop, 'second', { ...inMilestone, position: 2, depends: ['first', 'outside'] }));
      await backlogs.saveTask(task(shop, 'third', { ...inMilestone, position: 3, status: 'skipped' }));
      await backlogs.saveTask(task(shop, 'later', { milestoneId: queued, depends: [], position: 4 }));
      await backlogs.saveTask(task(shop, 'loose', { depends: [], position: 5 }));
      await db.app.get(RunRepository).change('first-1', (row) => {
        writeRunState(row, { status: 'running', currentStep: 'research', ownerPid: process.pid });
      });

      const { tasks, runs } = await db.app.get(StatsRepository).counted('2099-01-01T00:00:00.000Z', {
        milestones: true,
      });

      expect(runs).toEqual([]);
      expect(activeMilestonesOf(tasks)).toEqual([
        {
          backlog: 'shop',
          milestone: { id: active, number: 1, title: 'Milestone 1' },
          tasks: [
            { key: 'first-1', slug: 'first', status: 'running', depends: [], position: 1, runKey: 'first-1' },
            {
              key: 'second-1',
              slug: 'second',
              status: 'waiting',
              depends: ['first', 'outside'],
              position: 2,
              runKey: 'second-1',
            },
            { key: 'third-1', slug: 'third', status: 'skipped', depends: [], position: 3, runKey: 'third-1' },
          ],
        },
      ]);
      // A task with no milestone is read too, with no milestone fields, and is in no active milestone.
      const loose = {
        taskId: 'loose',
        milestoneId: null,
        milestoneNumber: null,
        milestoneTitle: null,
        milestoneStatus: null,
      };
      expect(tasks.filter((row) => row.milestoneId === null)).toEqual([expect.objectContaining(loose)]);
      expect(tasks.find((row) => row.taskId === 'loose')?.taskState).toBeDefined();
      const all = await db.app.get(StatsRepository).milestoneTasks();
      expect(all.filter((row) => row.milestoneId === null).map((row) => row.taskId)).toEqual(['loose']);
    } finally {
      await db.close();
    }
  });

  it('gives no task of a backlog without milestones, and no task unless they are asked for', async () => {
    const db = await repositoryDatabase();
    try {
      const backlogs = db.app.get(BacklogRepository);
      const id = (await saveBacklog(backlogs, 'shop')).id as number;
      await backlogs.saveMilestone(milestone(id, 1, 'queued'));
      const stats = db.app.get(StatsRepository);

      expect((await stats.counted(null, { milestones: true })).tasks).toEqual([]);

      await seedActiveMilestone(db, ['one']);
      expect((await stats.counted(null)).tasks).toEqual([]);
      expect((await stats.counted(null, { milestones: true })).tasks).toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it('gives the tasks of active, queued and accepted milestones with their status, times, planned flag and note', async () => {
    const db = await repositoryDatabase();
    try {
      const backlogs = db.app.get(BacklogRepository);
      const shop = (await saveBacklog(backlogs, 'shop')).id as number;
      const active = (await backlogs.saveMilestone(milestone(shop, 1, 'active'))).id as number;
      const queued = (await backlogs.saveMilestone(milestone(shop, 2, 'queued'))).id as number;
      const accepted = (await backlogs.saveMilestone(milestone(shop, 3, 'accepted'))).id as number;
      await backlogs.saveMilestone(milestone(shop, 4, 'proposed'));
      await backlogs.saveTask(task(shop, 'past', { milestoneId: accepted, depends: [], position: 1 }));
      await backlogs.saveTask(task(shop, 'now', { milestoneId: active, depends: ['past'], position: 2 }));
      await backlogs.saveTask(task(shop, 'next', { milestoneId: queued, depends: ['past'], position: 3 }));
      await backlogs.saveTask(task(shop, 'loose', { depends: [], position: 4 }));
      await db.app.get(RunRepository).change('past-1', (row) => {
        row.doneAt = '2026-11-10T00:00:00.000Z';
        row.taskNote = 'merged by hand';
      });
      const stats = db.app.get(StatsRepository);

      const tasks = await stats.milestoneTasks();

      expect(tasks.map(({ key, milestoneId, milestoneStatus }) => ({ key, milestoneId, milestoneStatus }))).toEqual([
        { key: 'past-1', milestoneId: accepted, milestoneStatus: 'accepted' },
        { key: 'now-1', milestoneId: active, milestoneStatus: 'active' },
        { key: 'next-1', milestoneId: queued, milestoneStatus: 'queued' },
        { key: 'loose-1', milestoneId: null, milestoneStatus: null },
      ]);
      expect(tasks[1]).toMatchObject({ planned: 1, doneAt: null, taskNote: '', createdAt: expect.any(String) });
      expect(tasks[0]).toMatchObject({ doneAt: '2026-11-10T00:00:00.000Z', taskNote: 'merged by hand' });
      // Only a task of an active milestone names the tasks it depends on.
      expect(tasks.map((row) => row.dependencySlugs)).toEqual([null, 'past', null, null]);
      expect(tasks).toEqual((await stats.counted(null, { milestones: true })).tasks);
      expect(activeMilestonesOf(tasks).map((entry) => entry.milestone.id)).toEqual([active]);
    } finally {
      await db.close();
    }
  });

  it('gives the milestone of every run, and of its subtasks, null for a run with none', async () => {
    const db = await repositoryDatabase();
    try {
      const { milestoneId } = await seedActiveMilestone(db, ['epic']);
      const data = db.app.get(DataSource).getRepository(RunEntity);
      const parent = await data.findOneByOrFail({ key: 'epic-1' });
      await data.save([
        {
          key: 'child',
          status: 'done',
          currentStep: 'done',
          runtime: 'claude',
          codeHost: '',
          parentRunId: parent.id,
          createdAt: parent.createdAt,
          updatedAt: parent.createdAt,
        },
        {
          key: 'plain',
          status: 'done',
          currentStep: 'done',
          runtime: 'claude',
          codeHost: '',
          createdAt: parent.createdAt,
          updatedAt: parent.createdAt,
        },
      ]);

      const { runs } = await db.app.get(StatsRepository).families(['epic-1', 'plain']);

      const byKey = new Map(runs.map((row) => [row.key, row.milestoneId]));
      expect(byKey.get('epic-1')).toBe(milestoneId);
      expect(byKey.get('child')).toBeNull();
      expect(byKey.get('plain')).toBeNull();
    } finally {
      await db.close();
    }
  });
});
