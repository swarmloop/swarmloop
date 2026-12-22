import { DataSource } from 'typeorm';
import type { BacklogChange } from '../../live/change';
import { LiveHub } from '../../live/live.hub';
import { backlogLine } from '../../contract/backlog/backlog';
import type { BacklogTaskRecord } from './backlog.repository';
import { BacklogRepository } from './backlog.repository';
import { repositoryDatabase } from '../repository.spec-helpers';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { RunEntity } from '../entities';
import { RunRepository } from '../runs/run.repository';
import { writeRunState, type RunStateChange } from '../run-state';

async function withBacklogs(
  body: (backlogs: BacklogRepository, db: Awaited<ReturnType<typeof repositoryDatabase>>) => Promise<void>,
): Promise<void> {
  const db = await repositoryDatabase();
  try {
    await body(db.app.get(BacklogRepository), db);
  } finally {
    await db.close();
  }
}

const NOW = '2026-11-12T10:00:00Z';

function task(backlogId: number, slug: string, overrides: Partial<BacklogTaskRecord> = {}): BacklogTaskRecord {
  return {
    key: `${slug}-1`,
    attachmentsOwner: null,
    backlogId,
    milestoneId: null,
    slug,
    title: `Task ${slug}`,
    description: 'Do the work',
    repositories: ['web', 'server'],
    covers: ['M1.R1'],
    depends: ['other'],
    files: ['a.ts', 'b.ts'],
    proof: ['a.spec.ts'],
    attachments: [],
    manual: true,
    fixesMain: 'web',
    fixesFlaky: null,
    status: 'pending',
    runKey: null,
    runState: null,
    note: '',
    runNow: false,
    mergeOk: false,
    merged: { web: 'abc123' },
    madeBy: 'planner',
    position: 1,
    createdAt: NOW,
    ...overrides,
  };
}

async function seedBacklog(backlogs: BacklogRepository, name = 'swarmloop') {
  return backlogs.saveBacklog({
    name,
    owner: 'ada',
    repositories: ['web', 'server'],
    mergeMode: 'ok',
    paused: true,
    createdAt: NOW,
  });
}

/** The run of a saved task starts: it takes a step, as the start command makes it, or the state `change` gives. */
async function startRun(
  db: Awaited<ReturnType<typeof repositoryDatabase>>,
  key: string,
  change: RunStateChange = { status: 'running', currentStep: 'research', ownerPid: process.pid },
): Promise<void> {
  await db.app.get(RunRepository).change(key, (run) => {
    writeRunState(run, change);
  });
}

describe('BacklogRepository', () => {
  it('round-trips a backlog, milestone, requirement, task, decision and event', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      const milestone = await backlogs.saveMilestone({
        backlogId: backlog.id as number,
        number: 1,
        title: 'First',
        goal: 'Goal',
        status: 'proposed',
        createdAt: NOW,
      });
      const requirement = await backlogs.saveRequirement({
        milestoneId: milestone.id as number,
        ref: 'M1.R1',
        text: 'It works',
        status: 'open',
      });
      const saved = await backlogs.saveTask(task(backlog.id as number, 'one', { milestoneId: milestone.id as number }));
      await backlogs.addDecision({ backlogId: backlog.id as number, text: 'Use SQLite', who: 'ada', createdAt: NOW });
      await backlogs.recordEvent(backlog.id as number, 'k1', 'main-red', { repository: 'web' });

      expect(await backlogs.listBacklogs()).toEqual([backlog]);
      expect(await backlogs.findBacklog('swarmloop')).toEqual(backlog);
      expect(await backlogs.findBacklog('none')).toBeNull();
      expect(await backlogs.milestones(backlog.id as number)).toEqual([milestone]);
      expect(await backlogs.requirements(backlog.id as number)).toEqual([requirement]);
      expect(await backlogs.tasks(backlog.id as number)).toEqual([saved]);
      expect(saved).toMatchObject({ covers: ['M1.R1'], merged: { web: 'abc123' }, manual: true, fixesMain: 'web' });
      expect(await backlogs.decisions(backlog.id as number)).toMatchObject([{ text: 'Use SQLite', who: 'ada' }]);
      expect(await backlogs.events(backlog.id as number, 10)).toMatchObject([
        { eventKey: 'k1', kind: 'main-red', facts: { repository: 'web' }, turn: null },
      ]);
    }));

  it('keeps the milestone a queued milestone waits for', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      const base = { backlogId: backlog.id as number, title: 'M', goal: '', createdAt: NOW };
      const first = await backlogs.saveMilestone({ ...base, number: 1, status: 'active' });
      const second = await backlogs.saveMilestone({
        ...base,
        number: 2,
        status: 'queued',
        queuedAfterId: first.id,
      });

      expect(await backlogs.milestones(backlog.id as number)).toEqual([
        { ...first, queuedAfterId: null },
        { ...second, queuedAfterId: first.id },
      ]);
    }));

  it('updates a saved task and keeps plan order', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = await seedBacklog(backlogs);
      const first = await backlogs.saveTask(task(backlog.id as number, 'b', { position: 2 }));
      await backlogs.saveTask(task(backlog.id as number, 'a', { position: 1 }));
      expect(first).toMatchObject({ status: 'waiting', runKey: null, runState: null, key: 'b-1' });
      await startRun(db, 'b-1');

      const tasks = await backlogs.tasks(backlog.id as number);
      expect(tasks.map((entry) => entry.slug)).toEqual(['a', 'b']);
      expect(tasks[1]).toMatchObject({ status: 'running', runKey: 'b-1', runState: 'working' });
      expect(await backlogs.findTaskByRunKey('b-1')).toMatchObject({ slug: 'b' });
      expect(await backlogs.findTaskByRunKey('a-1')).toBeNull();
      expect(await backlogs.findTaskByRunKey('missing')).toBeNull();
    }));

  it('finds the task of a backlog run, of a subtask or a part of a part through its epic, and none for a run outside a backlog', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = await seedBacklog(backlogs);
      await backlogs.saveTask(task(backlog.id as number, 'b'));
      await startRun(db, 'b-1');
      const epic = (await db.app.get(RunRepository).findRun('b-1')) as RunEntity;
      const manager = db.app.get(DataSource).manager;
      const copy = (key: string, parentRunId: number | null): Promise<RunEntity> =>
        manager.save(RunEntity, { ...epic, id: undefined, key, backlogId: null, taskId: null, parentRunId });
      const subtask = await copy('sub-1', epic.id);
      const outside = await copy('free-1', null);
      const part = await copy('part-1', subtask.id);
      const loose = await copy('loose-1', outside.id);

      expect(await backlogs.findTaskOfRun(epic)).toMatchObject({ slug: 'b' });
      expect(await backlogs.findTaskOfRun(subtask)).toMatchObject({ slug: 'b' });
      expect(await backlogs.findTaskOfRun(part)).toMatchObject({ slug: 'b' });
      expect(await backlogs.findTaskOfRun(outside)).toBeNull();
      expect(await backlogs.findTaskOfRun(loose)).toBeNull();
    }));

  it('holds one task of an id in a backlog, whatever key the second one is saved under, and the same id in another', () =>
    withBacklogs(async (backlogs) => {
      const first = await seedBacklog(backlogs, 'one');
      const second = await seedBacklog(backlogs, 'two');
      await backlogs.saveTask(task(first.id as number, 'a', { key: 'a-1' }));

      await expect(backlogs.saveTask(task(first.id as number, 'a', { key: 'a-2' }))).rejects.toThrow();
      await backlogs.saveTask(task(second.id as number, 'a', { key: 'a-3' }));

      expect((await backlogs.tasks(first.id as number)).map((entry) => entry.key)).toEqual(['a-1']);
      expect((await backlogs.tasks(second.id as number)).map((entry) => entry.key)).toEqual(['a-3']);
    }));

  it('moves the backlog change time to the run a new task inserts, and not for an update of the task', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = await seedBacklog(backlogs);
      const id = backlog.id as number;
      db.clock.advance(Date.parse(NOW) - db.clock.now() + 1000);
      const saved = await backlogs.saveTask(task(id, 'base', { depends: [] }));
      const [run] = await db.app.get(DataSource).query(`SELECT updated_at FROM runs WHERE backlog_id = ${id}`);
      const inserted = (await backlogs.findBacklog('swarmloop'))!.changedAt;
      expect(inserted).toBe(run.updated_at);
      expect(inserted).toBe(db.clock.iso());

      db.clock.advance(1000);
      await backlogs.saveTask({ ...saved, title: 'Renamed' });
      expect((await backlogs.findBacklog('swarmloop'))!.changedAt).toBe(inserted);
    }));

  it('stores a new task as one planned run with its title, prompt, slug and position, and nothing in backlog_tasks', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = await seedBacklog(backlogs);
      const id = backlog.id as number;
      await backlogs.saveTask(task(id, 'base', { depends: [], position: 1 }));
      const saved = await backlogs.saveTask(task(id, 'next', { depends: ['base', 'M1.R1'], position: 2 }));

      const rows = await db.app
        .get(DataSource)
        .query(
          `SELECT key, title, prompt, task_id, position, state, state_reason, current_step, attachments_owner, started_by, backlog_id, depends_refs FROM runs WHERE key = 'next-1'`,
        );
      expect(rows).toEqual([
        {
          key: 'next-1',
          title: 'Task next',
          prompt: 'Do the work',
          task_id: 'next',
          position: 2,
          state: 'waiting',
          state_reason: expect.stringContaining('"code":"NOT_STARTED"'),
          current_step: 'requirements',
          attachments_owner: expect.stringMatching(/^backlog\.\d+\.task\./),
          started_by: 'ada',
          backlog_id: id,
          depends_refs: '["M1.R1"]',
        },
      ]);
      expect(saved).toMatchObject({ key: 'next-1', runKey: null, depends: ['base', 'M1.R1'], status: 'waiting' });
      expect(await db.app.get(DataSource).query('SELECT run_id, depends_on_run_id FROM run_dependencies')).toEqual([
        { run_id: 2, depends_on_run_id: 1 },
      ]);
      expect(await db.app.get(DataSource).query('SELECT COUNT(*) AS n FROM backlog_tasks')).toEqual([{ n: 0 }]);
      expect(await db.app.get(DataSource).query('SELECT COUNT(*) AS n FROM flows')).toEqual([{ n: 2 }]);
    }));

  it('says the planned wait as the reason message, and the stored note once the run has started', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = await seedBacklog(backlogs);
      const saved = await backlogs.saveTask(task(backlog.id as number, 'a'));
      expect((await backlogs.saveTask({ ...saved, note: 'waits for its files' })).note).toBe('waits for its files');
      const [row] = await db.app.get(DataSource).query(`SELECT state_reason, task_note FROM runs WHERE key = 'a-1'`);
      expect(JSON.parse(row.state_reason)).toMatchObject({
        code: 'NOT_STARTED',
        on: 'backlog',
        message: 'waits for its files',
      });
      expect(row.task_note).toBe('');

      await startRun(db, 'a-1');
      const [started] = await backlogs.tasks(backlog.id as number);
      await backlogs.saveTask({ ...started, note: 'ready to merge' });
      expect((await backlogs.tasks(backlog.id as number))[0].note).toBe('ready to merge');
    }));

  it('keeps the title and prompt of a started run when its task is saved again', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = await seedBacklog(backlogs);
      const saved = await backlogs.saveTask(task(backlog.id as number, 'a'));
      await startRun(db, 'a-1');
      await backlogs.saveTask({ ...saved, title: 'Other title', description: 'Other prompt' });

      expect((await backlogs.tasks(backlog.id as number))[0]).toMatchObject({
        title: 'Task a',
        description: 'Do the work',
      });
    }));

  it('reads the dependencies of a task as the slugs of the runs it waits for, and relinks them on a save', () =>
    withBacklogs(async (backlogs) => {
      const id = (await seedBacklog(backlogs)).id as number;
      const later = await backlogs.saveTask(task(id, 'later', { depends: ['early'], position: 1 }));
      await backlogs.saveTask(task(id, 'early', { depends: [], position: 2 }));
      expect((await backlogs.tasks(id)).find((entry) => entry.slug === 'later')?.depends).toEqual(['early']);

      await backlogs.saveTask({ ...later });
      expect((await backlogs.tasks(id)).find((entry) => entry.slug === 'later')?.depends).toEqual(['early']);
      await backlogs.saveTask({ ...later, depends: [] });
      expect((await backlogs.tasks(id)).find((entry) => entry.slug === 'later')?.depends).toEqual([]);
    }));

  it('keeps a chained edge chained while an edit echoes it, and writes a newly added slug as written', () =>
    withBacklogs(async (backlogs) => {
      const id = (await seedBacklog(backlogs)).id as number;
      await backlogs.saveTask(task(id, 'a', { depends: [], position: 1 }));
      await backlogs.saveTask(task(id, 'b', { depends: [], position: 2 }));
      const read = async () => (await backlogs.tasks(id)).find((entry) => entry.slug === 'c');
      const saved = await backlogs.saveTask(task(id, 'c', { depends: ['a'], chained: ['a'], position: 3 }));
      expect(await read()).toMatchObject({ depends: ['a'], chained: ['a'] });

      await backlogs.saveTask({ ...saved, depends: ['a', 'b'], chained: ['a'] });
      expect(await read()).toMatchObject({ depends: ['a', 'b'], chained: ['a'] });

      await backlogs.saveTask({ ...saved, depends: ['b'], chained: ['a'] });
      expect(await read()).toMatchObject({ depends: ['b'], chained: [] });
    }));

  it('round-trips the attachments of a task and reads none as an empty list', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      const refs = [{ id: 'a'.repeat(32), name: 'mockup.png', size: 3 }];
      await backlogs.saveTask(task(backlog.id as number, 'with', { attachments: refs, position: 1 }));
      await backlogs.saveTask(task(backlog.id as number, 'without', { position: 2 }));
      const tasks = await backlogs.tasks(backlog.id as number);
      expect(tasks.map((record) => record.attachments)).toEqual([refs, []]);
    }));

  it('reads a new task at revision 0 and keeps the stored revision when a task read before a claim is saved', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      const saved = await backlogs.saveTask(task(backlog.id as number, 'a'));
      expect(saved.revision).toBe(0);
      const [before] = await backlogs.tasks(backlog.id as number);
      expect(before.revision).toBe(0);

      expect(await backlogs.claimTask(before.id as number, 0)).toBe(true);
      await backlogs.saveTask({ ...before, note: 'waits' });

      const [after] = await backlogs.tasks(backlog.id as number);
      expect(after).toMatchObject({ note: 'waits', revision: 1 });
    }));

  it('claims a task only at the revision it holds, and moves it by one', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      await backlogs.saveTask(task(backlog.id as number, 'a'));
      const [{ id }] = await backlogs.tasks(backlog.id as number);

      expect(await backlogs.claimTask(id as number, 0)).toBe(true);
      expect(await backlogs.claimTask(id as number, 0)).toBe(false);
      expect((await backlogs.tasks(backlog.id as number))[0].revision).toBe(1);
      expect(await backlogs.claimTask(id as number, 1)).toBe(true);
      expect((await backlogs.tasks(backlog.id as number))[0].revision).toBe(2);
    }));

  it('gives the backlog and milestone of each run key and leaves unknown keys out', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      const milestone = await backlogs.saveMilestone({
        backlogId: backlog.id as number,
        number: 3,
        title: 'Third',
        goal: '',
        status: 'active',
        createdAt: NOW,
      });
      await backlogs.saveTask(task(backlog.id as number, 'in', { milestoneId: milestone.id as number }));
      await backlogs.saveTask(task(backlog.id as number, 'item', { fixesMain: null }));

      const labels = await backlogs.labelsFor(['in-1', 'item-1', 'unknown']);

      expect([...labels.keys()].sort()).toEqual(['in-1', 'item-1']);
      expect(labels.get('in-1')).toEqual({ name: 'swarmloop', milestone: 3, task: 'in', fixesMain: 'web' });
      expect(labels.get('item-1')).toEqual({ name: 'swarmloop', milestone: null, task: 'item' });
      expect(backlogLine(labels.get('in-1')!)).toBe('swarmloop · M3');
      expect(backlogLine(labels.get('item-1')!)).toBe('swarmloop');
    }));

  it('keeps one row for an event key written twice', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      const id = backlog.id as number;

      expect(await backlogs.recordEvent(id, 'same', 'main-red', { repository: 'web' })).toBe(true);
      expect(await backlogs.recordEvent(id, 'same', 'main-green', { repository: 'server' })).toBe(false);

      expect(await backlogs.events(id, 10)).toMatchObject([{ kind: 'main-red', facts: { repository: 'web' } }]);
    }));

  describe('the task write listener', () => {
    function listening(backlogs: BacklogRepository) {
      const heard: unknown[] = [];
      backlogs.registerListener({
        taskSaved: async (before, after) => void heard.push(['saved', before?.description ?? null, after.description]),
        taskDeleted: async (gone) => void heard.push(['deleted', gone.slug]),
        decisionAdded: async (record) => void heard.push(['decided', record.text]),
      });
      return heard;
    }

    it('hears an add, a change, a delete and a decision once each write committed', () =>
      withBacklogs(async (backlogs) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const heard = listening(backlogs);

        const saved = await backlogs.saveTask(task(id, 'one', { depends: [] }));
        await backlogs.saveTask({ ...saved, description: 'Changed' });
        await backlogs.addDecision({ backlogId: id, text: 'Use SQLite', who: 'ada', createdAt: NOW });
        await backlogs.deleteTask(saved.id as number);

        expect(heard).toEqual([
          ['saved', null, 'Do the work'],
          ['saved', 'Do the work', 'Changed'],
          ['decided', 'Use SQLite'],
          ['deleted', 'one'],
        ]);
      }));

    it('hears nothing of a transaction that rolls back, and waits for the listener before it returns', () =>
      withBacklogs(async (backlogs) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const heard = listening(backlogs);
        await expect(
          backlogs.transaction(async (writers) => {
            await writers.saveTask(task(id, 'lost', { depends: [] }));
            throw new Error('stop');
          }),
        ).rejects.toThrow('stop');
        expect(heard).toEqual([]);

        let finished = false;
        backlogs.registerListener({
          taskSaved: async () => {
            await new Promise((resolve) => setImmediate(resolve));
            finished = true;
          },
          taskDeleted: async () => undefined,
          decisionAdded: async () => undefined,
        });
        await backlogs.saveTask(task(id, 'kept', { depends: [] }));
        expect(finished).toBe(true);
      }));
  });

  describe('the change a transaction reports to the live hub', () => {
    function heardBy(db: Awaited<ReturnType<typeof repositoryDatabase>>) {
      const hub = db.app.get(LiveHub);
      const backlogChanges: BacklogChange[] = [];
      const labels: string[] = [];
      hub.onBacklogChanged((change) => backlogChanges.push(change));
      hub.onChanged((change) => {
        if (change.kind === 'label') labels.push(change.key);
      });
      return { backlogChanges, labels };
    }

    it("reports one change with the task a person's write saved, and the task it deleted", () =>
      withBacklogs(async (backlogs, db) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const { backlogChanges, labels } = heardBy(db);

        const saved = await backlogs.saveTask(task(id, 'one', { depends: [] }));
        await backlogs.deleteTask(saved.id as number);

        const empty = {
          backlog: 'swarmloop',
          own: false,
          mergeMode: false,
          milestones: [],
          decisions: 0,
          requirements: false,
          events: 0,
          descriptions: [],
        };
        expect(backlogChanges).toEqual([
          { ...empty, tasks: ['one'], descriptions: ['one'], removedTasks: [] },
          { ...empty, tasks: [], removedTasks: ['one'] },
        ]);
        expect(labels).toEqual(['one-1', 'one-1']);
      }));

    it("reports one change with everything a planner turn's transaction wrote", () =>
      withBacklogs(async (backlogs, db) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const { backlogChanges } = heardBy(db);

        await backlogs.transaction(async (writers) => {
          const milestone = await writers.saveMilestone({
            backlogId: id,
            number: 2,
            title: 'Second',
            goal: 'Goal',
            status: 'proposed',
            createdAt: NOW,
          });
          await writers.saveRequirement({
            milestoneId: milestone.id as number,
            ref: 'M2.R1',
            text: 'It works',
            status: 'open',
          });
          await writers.saveTask(task(id, 'first', { milestoneId: milestone.id as number, depends: [] }));
          await writers.saveTask(task(id, 'second', { milestoneId: milestone.id as number, depends: [] }));
          await writers.addDecision({ backlogId: id, text: 'Use SQLite', who: 'ada', createdAt: NOW });
          await writers.recordEvent(id, 'turn-1', 'action', { action: 'add tasks' });
          await writers.recordEvent(id, 'turn-1', 'action', { action: 'add tasks' });
          await writers.saveBacklog({ ...(await writers.findBacklog('swarmloop'))!, paused: false });
        });

        expect(backlogChanges).toEqual([
          {
            backlog: 'swarmloop',
            own: true,
            mergeMode: false,
            tasks: ['first', 'second'],
            descriptions: ['first', 'second'],
            removedTasks: [],
            milestones: [2],
            decisions: 1,
            requirements: true,
            events: 1,
          },
        ]);
      }));

    it('reports a merge mode change, and not a pause, with the milestone a task moved from', () =>
      withBacklogs(async (backlogs, db) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const first = await backlogs.saveMilestone({
          backlogId: id,
          number: 1,
          title: 'A',
          goal: '',
          status: 'active',
          createdAt: NOW,
        });
        const second = await backlogs.saveMilestone({
          backlogId: id,
          number: 2,
          title: 'B',
          goal: '',
          status: 'proposed',
          createdAt: NOW,
        });
        const saved = await backlogs.saveTask(task(id, 'one', { milestoneId: first.id as number, depends: [] }));
        const { backlogChanges } = heardBy(db);
        const backlog = (await backlogs.findBacklog('swarmloop'))!;

        await backlogs.transaction(async (writers) => {
          await writers.saveBacklog({ ...backlog, paused: true });
          await writers.saveTask({ ...saved, milestoneId: second.id as number });
        });
        await backlogs.transaction((writers) =>
          writers.saveBacklog({ ...backlog, mergeMode: 'green' }).then(() => undefined),
        );

        expect(backlogChanges.map((change) => [change.mergeMode, change.milestones.sort()])).toEqual([
          [false, [1, 2]],
          [true, []],
        ]);
      }));

    it('reports nothing for a transaction that wrote nothing or threw', () =>
      withBacklogs(async (backlogs, db) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const { backlogChanges, labels } = heardBy(db);

        await backlogs.transaction(async (writers) => void (await writers.milestones(id)));
        await expect(
          backlogs.transaction(async (writers) => {
            await writers.saveTask(task(id, 'lost', { depends: [] }));
            throw new Error('stop');
          }),
        ).rejects.toThrow('stop');

        expect(backlogChanges).toEqual([]);
        expect(labels).toEqual([]);
      }));
  });

  it('writes nothing when a transaction fails', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      const id = backlog.id as number;

      await expect(
        backlogs.transaction(async (writers) => {
          await writers.saveTask(task(id, 'lost'));
          await writers.recordEvent(id, 'lost', 'main-red', {});
          throw new Error('stop');
        }),
      ).rejects.toThrow('stop');

      expect(await backlogs.tasks(id)).toEqual([]);
      expect(await backlogs.events(id, 10)).toEqual([]);
    }));

  it('writes everything of a transaction that succeeds', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      const id = backlog.id as number;

      await backlogs.transaction(async (writers) => {
        await writers.saveTask(task(id, 'kept'));
        await writers.recordEvent(id, 'kept', 'main-red', {});
      });

      expect(await backlogs.tasks(id)).toHaveLength(1);
      expect(await backlogs.events(id, 10)).toHaveLength(1);
    }));

  it('deletes a task, and keeps it when the transaction that deletes it fails', () =>
    withBacklogs(async (backlogs, db) => {
      const id = (await seedBacklog(backlogs)).id as number;
      const gone = await backlogs.saveTask(task(id, 'gone', { depends: [] }));
      await backlogs.saveTask(task(id, 'stays', { depends: ['gone'] }));
      const query = (sql: string) => db.app.get(DataSource).query(sql);
      expect(await query('SELECT COUNT(*) AS n FROM run_dependencies')).toEqual([{ n: 1 }]);

      await expect(
        backlogs.transaction(async (writers) => {
          await writers.deleteTask(gone.id as number);
          throw new Error('stop');
        }),
      ).rejects.toThrow('stop');
      expect((await backlogs.tasks(id)).map((record) => record.slug)).toEqual(['gone', 'stays']);

      await backlogs.deleteTask(gone.id as number);
      expect((await backlogs.tasks(id)).map((record) => record.slug)).toEqual(['stays']);
      expect(await query(`SELECT key FROM runs WHERE key = 'gone-1'`)).toEqual([]);
      expect(await query('SELECT COUNT(*) AS n FROM run_dependencies')).toEqual([{ n: 0 }]);
      expect(await query('SELECT COUNT(*) AS n FROM flows')).toEqual([{ n: 1 }]);
    }));

  it('counts a place only for a task whose run or a subtask of its run is working', () =>
    withBacklogs(async (backlogs, db) => {
      const id = (await seedBacklog(backlogs)).id as number;
      await backlogs.saveTask(task(id, 'idle'));
      await backlogs.saveTask(task(id, 'working'));
      await backlogs.saveTask(task(id, 'waiting'));
      await backlogs.saveTask(task(id, 'failed'));
      await backlogs.saveTask(task(id, 'stopped'));
      const parent = await backlogs.saveTask(task(id, 'parent'));
      await backlogs.saveTask(task(id, 'merged', { status: 'merged' }));
      await startRun(db, 'working-1');
      await startRun(db, 'waiting-1', { status: 'waiting', currentStep: 'implement' });
      await startRun(db, 'failed-1', { status: 'failed', currentStep: 'implement' });
      await startRun(db, 'stopped-1', { status: 'stopped', currentStep: 'implement' });
      await startRun(db, 'parent-1', { status: 'waiting', currentStep: 'implement' });
      const runs = db.app.get(RunRepository);
      await runs.openSubtask('parent-1-sub', parent.id as number, 'sub');
      await startRun(db, 'parent-1-sub');

      expect(await backlogs.heldPlaces()).toBe(2);
    }));

  it('shows the settled status a task keeps over the state of its run', () =>
    withBacklogs(async (backlogs, db) => {
      const id = (await seedBacklog(backlogs)).id as number;
      const saved = await backlogs.saveTask(task(id, 'done'));
      await startRun(db, 'done-1');
      await backlogs.saveTask({ ...saved, status: 'merged', merged: { web: 'abc' } });

      expect(await backlogs.tasks(id)).toMatchObject([{ status: 'merged', merged: { web: 'abc' } }]);
      expect(await db.app.get(DataSource).query(`SELECT task_status FROM runs WHERE key = 'done-1'`)).toEqual([
        { task_status: 'merged' },
      ]);
    }));

  it('reads the newest main event of a repository and nothing for another', () =>
    withBacklogs(async (backlogs) => {
      const id = (await seedBacklog(backlogs)).id as number;
      expect(await backlogs.latestMainEvent(id, 'web')).toBeNull();

      await backlogs.recordEvent(id, 'main-red:web:a1', 'main-red', {});
      await backlogs.recordEvent(id, 'main-red:server:b1', 'main-red', {});
      expect(await backlogs.latestMainEvent(id, 'web')).toBe('main-red');

      await backlogs.recordEvent(id, 'main-green:web:a2', 'main-green', {});
      expect(await backlogs.latestMainEvent(id, 'web')).toBe('main-green');
      expect(await backlogs.latestMainEvent(id, 'server')).toBe('main-red');
    }));

  it('reads the newest main event of each repository of each backlog, and nothing for a backlog with none', () =>
    withBacklogs(async (backlogs) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const blog = (await seedBacklog(backlogs, 'blog')).id as number;
      await seedBacklog(backlogs, 'quiet');
      const main = (backlogId: number, kind: 'main-red' | 'main-green', repository: string, head: string) =>
        backlogs.recordEvent(backlogId, `${kind}:${repository}:${head}`, kind, { repository, head });

      await main(shop, 'main-red', 'web', 'a1');
      await main(shop, 'main-red', 'server', 'b1');
      await main(blog, 'main-green', 'web', 'c1');
      await main(shop, 'main-green', 'web', 'a2');

      expect(await backlogs.latestMainEvents()).toEqual([
        { backlogId: shop, repository: 'server', kind: 'main-red' },
        { backlogId: shop, repository: 'web', kind: 'main-green' },
        { backlogId: blog, repository: 'web', kind: 'main-green' },
      ]);
    }));

  it('reads when the latest task of each backlog merged, in a milestone or not, and nothing for a backlog with none', () =>
    withBacklogs(async (backlogs, db) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const blog = (await seedBacklog(backlogs, 'blog')).id as number;
      await seedBacklog(backlogs, 'quiet');
      const milestone = (
        await backlogs.saveMilestone({
          backlogId: shop,
          number: 1,
          title: 'Checkout',
          goal: '',
          status: 'active',
          createdAt: NOW,
        })
      ).id as number;
      const data = db.app.get(DataSource);
      const finish = (key: string, doneAt: string) =>
        data.query(`UPDATE runs SET done_at = $1 WHERE key = $2`, [doneAt, key]);
      await backlogs.saveTask(task(shop, 'planned', { milestoneId: milestone, status: 'merged' }));
      await backlogs.saveTask(task(shop, 'item', { status: 'merged' }));
      await backlogs.saveTask(task(shop, 'dropped', { status: 'skipped' }));
      await backlogs.saveTask(task(blog, 'by-outcome'));
      await backlogs.saveTask(task(blog, 'failed'));
      await finish('planned-1', '2026-11-10T10:00:00.000Z');
      await finish('item-1', '2026-11-11T08:00:00.000Z');
      await finish('dropped-1', '2026-11-12T08:00:00.000Z');
      await data.query(`UPDATE runs SET state = 'done', done_at = $1, merge_outcome = $2 WHERE key = 'by-outcome-1'`, [
        '2026-11-09T09:00:00.000Z',
        JSON.stringify({ merged: { web: 'abc' } }),
      ]);
      await data.query(`UPDATE runs SET state = 'failed', done_at = $1 WHERE key = 'failed-1'`, [
        '2026-11-12T09:00:00.000Z',
      ]);

      expect(await backlogs.lastMerges()).toEqual([
        { backlogId: shop, doneAt: '2026-11-11T08:00:00.000Z' },
        { backlogId: blog, doneAt: '2026-11-09T09:00:00.000Z' },
      ]);
    }));

  it('lists every milestone of every backlog with its goal and status, by backlog id and number', () =>
    withBacklogs(async (backlogs) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const blog = (await seedBacklog(backlogs, 'blog')).id as number;
      const milestone = (backlogId: number, number: number, status: 'active' | 'queued' | 'accepted') =>
        backlogs.saveMilestone({
          backlogId,
          number,
          title: `Title ${number}`,
          goal: `Goal ${number}`,
          status,
          createdAt: NOW,
        });
      const second = (await milestone(shop, 2, 'queued')).id as number;
      const first = (await milestone(shop, 1, 'accepted')).id as number;
      const other = (await milestone(blog, 1, 'active')).id as number;

      expect(await backlogs.allMilestones()).toEqual([
        {
          backlogName: 'shop',
          backlogId: shop,
          id: first,
          number: 1,
          title: 'Title 1',
          goal: 'Goal 1',
          status: 'accepted',
        },
        {
          backlogName: 'shop',
          backlogId: shop,
          id: second,
          number: 2,
          title: 'Title 2',
          goal: 'Goal 2',
          status: 'queued',
        },
        {
          backlogName: 'blog',
          backlogId: blog,
          id: other,
          number: 1,
          title: 'Title 1',
          goal: 'Goal 1',
          status: 'active',
        },
      ]);
    }));

  it('says which of the asked milestones of a backlog are accepted, reading only their status', () =>
    withBacklogs(async (backlogs, db) => {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const blog = (await seedBacklog(backlogs, 'blog')).id as number;
      const milestone = (backlogId: number, number: number, status: 'active' | 'queued' | 'accepted') =>
        backlogs.saveMilestone({ backlogId, number, title: `T${number}`, goal: 'Goal', status, createdAt: NOW });
      await milestone(shop, 1, 'accepted');
      await milestone(shop, 2, 'queued');
      await milestone(shop, 3, 'accepted');
      await milestone(blog, 1, 'accepted');
      const meter = meterDatabase(db.app.get(DataSource));

      const asked = await meter.measure(() => backlogs.acceptedAmong('shop', [1, 2, 4]));

      expect(asked.result).toEqual([1]);
      expect(asked.statements).toBe(2);
      expect(asked.sources.join(' ')).not.toMatch(/FROM "?(run|backlog_task)/i);
      expect(await backlogs.acceptedAmong('shop', [])).toEqual([]);
      expect(await backlogs.acceptedAmong('missing', [1])).toEqual([]);
    }));

  it('does not let a wildcard character in a repository name match another repository', () =>
    withBacklogs(async (backlogs) => {
      const id = (await seedBacklog(backlogs)).id as number;
      await backlogs.recordEvent(id, 'main-red:web-1:a1', 'main-red', {});

      expect(await backlogs.latestMainEvent(id, 'web_1')).toBeNull();
      expect(await backlogs.latestMainEvent(id, '%')).toBeNull();
    }));
});
