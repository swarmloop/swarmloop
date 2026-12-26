import { repositoryDatabase, repositoryVisit } from '../repository.spec-helpers';
import { activeMilestonesOf } from '../stats/milestone-tasks';
import { milestone, saveBacklog, task } from '../stats/stats.repository.spec-helpers';
import { activeTasksOf, BacklogSummaryReads } from './summary-reads';
import type { RunEntity } from '../entities';
import { RunRepository } from '../runs/run.repository';
import { writeRunState } from '../run-state';
import { VisitRepository } from '../visits/visit.repository';
import { BacklogRepository } from './backlog.repository';

type Db = Awaited<ReturnType<typeof repositoryDatabase>>;

async function withBacklog(body: (db: Db, id: number, changedAt: () => Promise<string>) => Promise<void>) {
  const db = await repositoryDatabase();
  try {
    const backlogs = db.app.get(BacklogRepository);
    const { id } = await backlogs.saveBacklog({
      name: 'crm',
      owner: 'ada',
      repositories: ['web'],
      mergeMode: 'green',
      paused: false,
      createdAt: db.clock.iso(),
    });
    await body(db, id as number, async () => (await backlogs.findBacklog('crm'))!.changedAt);
  } finally {
    await db.close();
  }
}

/** A waiting run that belongs to the backlog, stored with the clock where it stands. */
async function openRun(db: Db, key: string, backlogId: number | null): Promise<RunEntity> {
  const run = db.app.get(RunRepository).newWaitingRun(key, '/target');
  run.backlogId = backlogId;
  return db.app.get(RunRepository).insertRun(run);
}

describe('the change times of a backlog row', () => {
  it('starts a new backlog changed when it was created, with no message', () =>
    withBacklog(async (db, id, changedAt) => {
      const stored = (await db.app.get(BacklogRepository).findBacklog('crm'))!;
      expect(stored).toMatchObject({ id, changedAt: stored.createdAt, lastMessageAt: null });
      expect(await changedAt()).toBe(stored.createdAt);
    }));

  it('moves changedAt when a run of the backlog is inserted, and not for a run with no backlog', () =>
    withBacklog(async (db, id, changedAt) => {
      const created = await changedAt();
      db.clock.advance(1000);
      await openRun(db, 'free', null);
      expect(await changedAt()).toBe(created);
      await openRun(db, 'run-1', id);
      expect(await changedAt()).toBe(db.clock.iso());
    }));

  it('moves changedAt on a change of a run, a claim and a release', () =>
    withBacklog(async (db, id, changedAt) => {
      const runs = db.app.get(RunRepository);
      await openRun(db, 'run-1', id);
      db.clock.advance(1000);
      await runs.change('run-1', (run) => {
        run.prompt = 'new';
      });
      expect(await changedAt()).toBe(db.clock.iso());

      db.clock.advance(1000);
      const claimed = await runs.claim('run-1', 'research');
      expect(await changedAt()).toBe(db.clock.iso());

      db.clock.advance(1000);
      await runs.release(claimed, { status: 'waiting' });
      expect(await changedAt()).toBe(db.clock.iso());
    }));

  it('moves changedAt when a visit ends and when its relaunch is ended', () =>
    withBacklog(async (db, id, changedAt) => {
      const runs = db.app.get(RunRepository);
      const visits = db.app.get(VisitRepository);
      await openRun(db, 'run-1', id);
      const begun = await runs.begin('run-1', 'code-review');
      db.clock.advance(1000);
      const finishedAt = db.clock.iso();
      const note = { at: finishedAt, relaunched: true };
      const cut = await visits.finalize(begun.activeAttempt, begun, {
        ...repositoryVisit(),
        finishedAt,
        killReason: 'process died',
        documents: [{ kind: 'interruption', fileName: '', body: JSON.stringify(note) }],
      });
      expect(await changedAt()).toBe(finishedAt);

      db.clock.advance(1000);
      const fresh = (await runs.findRun('run-1'))!;
      writeRunState(fresh, { status: 'failed', ownerPid: null });
      await visits.endRelaunch(fresh, cut!, { ...note, relaunched: false, cause: 'start' }, db.clock.iso());
      expect(await changedAt()).toBe(db.clock.iso());
    }));

  it('moves changedAt when a milestone is inserted, and not when one is updated', () =>
    withBacklog(async (db, id, changedAt) => {
      const backlogs = db.app.get(BacklogRepository);
      db.clock.advance(1000);
      const milestone = await backlogs.saveMilestone({
        backlogId: id,
        number: 1,
        title: 'M1',
        goal: '',
        status: 'active',
        createdAt: db.clock.iso(),
      });
      expect(await changedAt()).toBe(db.clock.iso());

      db.clock.advance(1000);
      await backlogs.saveMilestone({ ...milestone, title: 'Renamed' });
      expect(await changedAt()).toBe(milestone.createdAt);
    }));

  it('sets lastMessageAt from a new message, once per key, and leaves changedAt', () =>
    withBacklog(async (db, id, changedAt) => {
      const backlogs = db.app.get(BacklogRepository);
      const created = await changedAt();
      db.clock.advance(1000);
      const message = {
        backlogId: id,
        messageKey: 'm1',
        author: 'person' as const,
        kind: 'message' as const,
        text: 'hello',
        proposes: null,
        turn: null,
        attachments: [],
        offers: [],
        createdAt: db.clock.iso(),
      };
      expect(await backlogs.transaction((writers) => writers.addMessage(message))).toBe(true);
      db.clock.advance(1000);
      expect(
        await backlogs.transaction((writers) => writers.addMessage({ ...message, createdAt: db.clock.iso() })),
      ).toBe(false);
      expect((await backlogs.findBacklog('crm'))!.lastMessageAt).toBe(message.createdAt);
      expect(await changedAt()).toBe(created);
    }));

  it('keeps the times when a record read earlier is saved again', () =>
    withBacklog(async (db, id, changedAt) => {
      const backlogs = db.app.get(BacklogRepository);
      const before = (await backlogs.findBacklog('crm'))!;
      db.clock.advance(1000);
      await openRun(db, 'run-1', id);
      await backlogs.saveBacklog({ ...before, paused: true });
      expect(await changedAt()).toBe(db.clock.iso());
      expect((await backlogs.findBacklog('crm'))!.paused).toBe(true);
    }));
});

describe('BacklogSummaryReads.taskRows', () => {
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

      const tasks = await db.app.get(BacklogSummaryReads).taskRows();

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
      // What the estimate reads: the tasks of the active milestone in task order, a run only for a task that has started.
      expect(
        activeTasksOf(tasks).map(({ slug, status, depends, run }) => [slug, status, depends, run?.key ?? null]),
      ).toEqual([
        ['first', 'running', [], 'first-1'],
        ['second', 'waiting', ['first', 'outside'], null],
        ['third', 'skipped', [], null],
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
    } finally {
      await db.close();
    }
  });

  it('gives the tasks of active, queued and accepted milestones with their status, times, planned flag and note', async () => {
    const db = await repositoryDatabase();
    try {
      const backlogs = db.app.get(BacklogRepository);
      const shop = (await saveBacklog(backlogs, 'shop')).id as number;
      const other = (await saveBacklog(backlogs, 'other')).id as number;
      const active = (await backlogs.saveMilestone(milestone(shop, 1, 'active'))).id as number;
      const queued = (await backlogs.saveMilestone(milestone(shop, 2, 'queued'))).id as number;
      const accepted = (await backlogs.saveMilestone(milestone(shop, 3, 'accepted'))).id as number;
      await backlogs.saveMilestone(milestone(shop, 4, 'proposed'));
      await backlogs.saveTask(task(shop, 'past', { milestoneId: accepted, depends: [], position: 1 }));
      await backlogs.saveTask(task(shop, 'now', { milestoneId: active, depends: ['past'], position: 2 }));
      await backlogs.saveTask(task(shop, 'next', { milestoneId: queued, depends: ['past'], position: 3 }));
      await backlogs.saveTask(task(shop, 'loose', { depends: [], position: 4 }));
      await backlogs.saveTask(task(other, 'elsewhere', { depends: [], position: 1 }));
      await db.app.get(RunRepository).change('past-1', (row) => {
        row.doneAt = '2026-11-10T00:00:00.000Z';
        row.taskNote = 'merged by hand';
      });
      const reads = db.app.get(BacklogSummaryReads);

      const tasks = await reads.taskRows([shop]);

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
      expect((await reads.taskRows()).map((row) => row.key)).toEqual([...tasks.map((row) => row.key), 'elsewhere-1']);
      expect(await reads.taskRows([])).toEqual([]);
    } finally {
      await db.close();
    }
  });
  it('gives the rows of the runs with these keys only, each equal to its row in a full read', async () => {
    const db = await repositoryDatabase();
    try {
      const backlogs = db.app.get(BacklogRepository);
      const shop = (await saveBacklog(backlogs, 'shop')).id as number;
      const active = (await backlogs.saveMilestone(milestone(shop, 1, 'active'))).id as number;
      await backlogs.saveTask(task(shop, 'first', { milestoneId: active, depends: [], position: 1 }));
      await backlogs.saveTask(task(shop, 'second', { milestoneId: active, depends: ['first'], position: 2 }));
      await backlogs.saveTask(task(shop, 'third', { depends: [], position: 3 }));
      await openRun(db, 'free', null);
      const reads = db.app.get(BacklogSummaryReads);
      const all = await reads.taskRows();

      const some = await reads.taskRows(undefined, ['third-1', 'first-1', 'free', 'no-such-run']);

      expect(some.map(({ key }) => key)).toEqual(['first-1', 'third-1']);
      expect(some).toEqual(all.filter(({ key }) => key !== 'second-1'));
      expect(await reads.taskRows(undefined, [])).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
