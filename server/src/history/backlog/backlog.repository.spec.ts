import { DataSource } from 'typeorm';
import { backlogLine } from '../../contract/backlog/backlog';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { reportOf } from '../../testing/query-count.spec-helpers';
import { RunEntity } from '../entities';
import { RunRepository } from '../runs/run.repository';
import type { BacklogRepository } from './backlog.repository';
import type { BacklogRecord } from './writers';
import type { repositoryDatabase } from '../repository.spec-helpers';
import { NOW, seedBacklog, startRun, task, withBacklogs } from './backlog.repository.spec-helpers';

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

  it('stores a new task as one planned run with its title, prompt, slug and position', () =>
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

      expect(await backlogs.claimTasks([{ id: before.id as number, expectedRevision: 0 }])).toEqual([before.id]);
      await backlogs.saveTask({ ...before, note: 'waits' });

      const [after] = await backlogs.tasks(backlog.id as number);
      expect(after).toMatchObject({ note: 'waits', revision: 1 });
    }));

  it('claims a task only at the revision it holds, and moves it by one', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      await backlogs.saveTask(task(backlog.id as number, 'a'));
      const [{ id }] = await backlogs.tasks(backlog.id as number);

      expect(await backlogs.claimTasks([{ id: id as number, expectedRevision: 0 }])).toEqual([id]);
      expect(await backlogs.claimTasks([{ id: id as number, expectedRevision: 0 }])).toEqual([]);
      expect((await backlogs.tasks(backlog.id as number))[0].revision).toBe(1);
      expect(await backlogs.claimTasks([{ id: id as number, expectedRevision: 1 }])).toEqual([id]);
      expect((await backlogs.tasks(backlog.id as number))[0].revision).toBe(2);
    }));

  it('holds a task only at the revision it holds, and leaves the revision', () =>
    withBacklogs(async (backlogs) => {
      const backlog = await seedBacklog(backlogs);
      await backlogs.saveTask(task(backlog.id as number, 'a'));
      const [{ id }] = await backlogs.tasks(backlog.id as number);

      expect(await backlogs.holdTasks([{ id: id as number, expectedRevision: 0 }])).toEqual([id]);
      expect((await backlogs.tasks(backlog.id as number))[0].revision).toBe(0);

      expect(await backlogs.claimTasks([{ id: id as number, expectedRevision: 0 }])).toEqual([id]);
      const claimed = await backlogs.tasks(backlog.id as number);
      expect(await backlogs.holdTasks([{ id: id as number, expectedRevision: 0 }])).toEqual([]);
      expect(await backlogs.tasks(backlog.id as number)).toEqual(claimed);
      expect(claimed[0].revision).toBe(1);

      expect(await backlogs.holdTasks([{ id: id as number, expectedRevision: 1 }])).toEqual([id]);
      expect((await backlogs.tasks(backlog.id as number))[0].revision).toBe(1);
    }));

  it('reads only the tasks of the given ids, in plan order, each with its depends', () =>
    withBacklogs(async (backlogs) => {
      const id = (await seedBacklog(backlogs)).id as number;
      await backlogs.saveTask(task(id, 'a', { position: 1 }));
      await backlogs.saveTask(task(id, 'b', { position: 2 }));
      await backlogs.saveTask(task(id, 'c', { depends: ['a'], position: 3 }));
      const [a, , c] = await backlogs.tasks(id);

      expect((await backlogs.tasksById(id, [c.id as number])).map(({ slug, depends }) => [slug, depends])).toEqual([
        ['c', ['a']],
      ]);
      expect((await backlogs.tasksById(id, [c.id as number, a.id as number])).map(({ slug }) => slug)).toEqual([
        'a',
        'c',
      ]);
      expect(await backlogs.tasksById(id, [])).toEqual([]);
    }));

  describe('writeNote', () => {
    const live = { backlog: 'crm', milestone: 3 };

    async function planned(backlogs: BacklogRepository) {
      const backlog = await seedBacklog(backlogs);
      await backlogs.saveTask(task(backlog.id as number, 'a'));
      const read = async () => (await backlogs.taskRun(backlog.id as number, 'a'))!;
      return { backlogId: backlog.id as number, read };
    }

    it('writes only the note of the run row it read, with no read, and leaves the rest and the revision', () =>
      withBacklogs(async (backlogs, db) => {
        const { backlogId, read } = await planned(backlogs);
        const before = await read();
        const meter = meterDatabase(db.app.get(DataSource));

        const measured = await meter.measure(() => backlogs.writeNote(before.run, 'waits for a free place', live));

        expect(measured.result).toBe(true);
        expect(measured.sources.filter((text) => /^\s*select/i.test(text))).toEqual([]);
        expect((await backlogs.tasks(backlogId))[0]).toEqual({ ...before.task, note: 'waits for a free place' });
        const after = await read();
        expect(await backlogs.writeNote(after.run, '', live)).toBe(true);
        expect((await backlogs.tasks(backlogId))[0]).toEqual(before.task);
      }));

    it('puts the task, its backlog and its milestone in the live change, from what the caller gives', () =>
      withBacklogs(async (backlogs) => {
        const { read } = await planned(backlogs);
        const { run } = await read();

        const { result, changes } = await backlogs.transactionChanges((writers) =>
          writers.writeNote(run, 'waits', live),
        );

        expect(result).toBe(true);
        expect(changes).toEqual([expect.objectContaining({ backlog: 'crm', tasks: ['a'], milestones: [3] })]);
        const none = await backlogs.transactionChanges((writers) => writers.writeNote(run, 'again', live));
        expect(none).toEqual({ result: false, changes: [] });
      }));

    it('writes nothing for a row that changed since: a revision, a note another write wrote, a skip', () =>
      withBacklogs(async (backlogs) => {
        const { backlogId, read } = await planned(backlogs);
        const first = await read();
        expect(await backlogs.writeNote(first.run, 'first', live)).toBe(true);
        expect(await backlogs.writeNote(first.run, 'second', live)).toBe(false);
        expect((await backlogs.tasks(backlogId))[0].note).toBe('first');

        const second = await read();
        await backlogs.claimTasks([{ id: first.task.id as number, expectedRevision: 0 }]);
        expect(await backlogs.writeNote(second.run, 'second', live)).toBe(false);

        const claimed = await read();
        await backlogs.saveTask({ ...claimed.task, status: 'skipped' });
        expect(await backlogs.writeNote(claimed.run, 'second', live)).toBe(false);
        const skipped = await read();
        expect(await backlogs.writeNote(skipped.run, 'second', live)).toBe(false);
        expect((await backlogs.tasks(backlogId))[0]).toEqual(skipped.task);
      }));

    it('writes the note of a row that is not planned to the note the task keeps', () =>
      withBacklogs(async (backlogs, db) => {
        const { backlogId, read } = await planned(backlogs);
        const { task: stored, run } = await read();
        await db.app
          .get(DataSource)
          .getRepository(RunEntity)
          .update({ id: run.id }, { state: 'working', stateReason: null });
        const started = await read();

        expect(await backlogs.writeNote(started.run, 'could not start', live)).toBe(true);
        expect(await backlogs.writeNote(started.run, 'again', live)).toBe(false);
        expect(started.run.id).toBe(stored.id);
        expect((await backlogs.tasks(backlogId))[0].note).toBe('could not start');
      }));
  });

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

      // Counted under an operation of its own, so a background read of an earlier write is not counted with it.
      const { result: labels, report } = await reportOf({ kind: 'request', name: 'labels' }, () =>
        backlogs.labelsFor(['in-1', 'item-1', 'unknown']),
      );

      expect(report.statements).toHaveLength(1);

      expect([...labels.keys()].sort()).toEqual(['in-1', 'item-1']);
      expect(labels.get('in-1')).toEqual({ name: 'swarmloop', milestone: 3, task: 'in', fixesMain: 'web' });
      expect(labels.get('item-1')).toEqual({ name: 'swarmloop', milestone: null, task: 'item' });
      expect(backlogLine(labels.get('in-1')!)).toBe('swarmloop · M3');
      expect(backlogLine(labels.get('item-1')!)).toBe('swarmloop');
    }));

  it('keeps one row for an event key written twice', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = await seedBacklog(backlogs);
      const id = backlog.id as number;
      const meter = meterDatabase(db.app.get(DataSource));

      const first = await meter.measure(() => backlogs.recordEvent(id, 'same', 'main-red', { repository: 'web' }));
      const second = await meter.measure(() =>
        backlogs.recordEvent(id, 'same', 'main-green', { repository: 'server' }),
      );

      expect(first.result).toBe(true);
      expect(first.sources.filter((source) => /INSERT/i.test(source))).toHaveLength(1);
      expect(second.result).toBe(false);
      expect(second.sources.filter((source) => /INSERT|ROLLBACK/i.test(source))).toEqual([]);

      expect(await backlogs.events(id, 10)).toMatchObject([{ kind: 'main-red', facts: { repository: 'web' } }]);
    }));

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
          await writers.deleteTasks([gone.id as number]);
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

  it('deleting a milestone removes it and its requirements and names its number in the transaction change', () =>
    withBacklogs(async (backlogs, db) => {
      const id = (await seedBacklog(backlogs)).id as number;
      const milestone = await backlogs.saveMilestone({
        backlogId: id,
        number: 2,
        title: 'Second',
        goal: '',
        status: 'proposed',
        createdAt: NOW,
      });
      await backlogs.saveRequirement({
        milestoneId: milestone.id as number,
        ref: 'M2.R1',
        text: 'One',
        status: 'open',
      });
      await backlogs.saveRequirement({
        milestoneId: milestone.id as number,
        ref: 'M2.R2',
        text: 'Two',
        status: 'open',
      });

      const { changes } = await backlogs.transactionChanges((writers) =>
        writers.deleteMilestone(milestone.id as number),
      );

      expect(await backlogs.milestones(id)).toEqual([]);
      expect(await db.app.get(DataSource).query('SELECT COUNT(*) AS n FROM backlog_requirements')).toEqual([{ n: 0 }]);
      expect(changes).toMatchObject([{ backlog: 'swarmloop', milestones: [2], requirements: true }]);
    }));

  it('gives a milestone number one above the highest the backlog ever gave, and never a deleted one again', () =>
    withBacklogs(async (backlogs) => {
      const id = (await seedBacklog(backlogs)).id as number;
      const add = async (number: number) =>
        backlogs.saveMilestone({ backlogId: id, number, title: 'M', goal: '', status: 'proposed', createdAt: NOW });
      await add(1);
      const third = await add(3);

      expect(await backlogs.claimMilestoneNumber(id)).toBe(4);
      await backlogs.deleteMilestone(third.id as number);
      expect(await backlogs.claimMilestoneNumber(id)).toBe(5);
    }));

  it('claims several tasks in one write, or none when one of them changed since', () =>
    withBacklogs(async (backlogs) => {
      const id = (await seedBacklog(backlogs)).id as number;
      await backlogs.saveTask(task(id, 'a'));
      await backlogs.saveTask(task(id, 'b'));
      const [a, b] = await backlogs.tasks(id);
      await backlogs.claimTasks([{ id: b.id as number, expectedRevision: 0 }]);

      expect(
        await backlogs.claimTasks([
          { id: a.id as number, expectedRevision: 0 },
          { id: b.id as number, expectedRevision: 0 },
        ]),
      ).toEqual([]);
      expect((await backlogs.tasks(id)).map((record) => record.revision)).toEqual([0, 1]);

      const moved = await backlogs.claimTasks([
        { id: a.id as number, expectedRevision: 0 },
        { id: b.id as number, expectedRevision: 1 },
      ]);
      expect(moved.sort()).toEqual([a.id, b.id].sort());
      expect((await backlogs.tasks(id)).map((record) => record.revision)).toEqual([1, 2]);
    }));

  it('holds several tasks in one write and leaves their revisions, or holds none when one of them changed since', () =>
    withBacklogs(async (backlogs) => {
      const id = (await seedBacklog(backlogs)).id as number;
      await backlogs.saveTask(task(id, 'a'));
      await backlogs.saveTask(task(id, 'b'));
      const [a, b] = await backlogs.tasks(id);
      await backlogs.claimTasks([{ id: b.id as number, expectedRevision: 0 }]);

      expect(
        await backlogs.holdTasks([
          { id: a.id as number, expectedRevision: 0 },
          { id: b.id as number, expectedRevision: 0 },
        ]),
      ).toEqual([]);

      const held = await backlogs.holdTasks([
        { id: a.id as number, expectedRevision: 0 },
        { id: b.id as number, expectedRevision: 1 },
      ]);
      expect(held.sort()).toEqual([a.id, b.id].sort());
      expect((await backlogs.tasks(id)).map((record) => record.revision)).toEqual([0, 1]);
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
      await main(blog, 'main-green', 'api', 'd1');
      await main(blog, 'main-red', 'api', 'd2');
      await main(shop, 'main-green', 'server', 'b2');
      await backlogs.recordEvent(shop, 'main-red:legacy:z1', 'main-red', {});

      expect(await backlogs.latestMainEvents()).toEqual([
        { backlogId: shop, repository: 'web', kind: 'main-green' },
        { backlogId: shop, repository: 'server', kind: 'main-green' },
        { backlogId: blog, repository: 'web', kind: 'main-green' },
        { backlogId: blog, repository: 'api', kind: 'main-red' },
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

  describe('the reads of a pass', () => {
    /** Two backlogs with milestones, requirements, tasks that depend on each other, a chained edge and an epic with nested parts. */
    async function twoBacklogs(backlogs: BacklogRepository, db: Awaited<ReturnType<typeof repositoryDatabase>>) {
      const shop = (await seedBacklog(backlogs, 'shop')).id as number;
      const blog = (await seedBacklog(backlogs, 'blog')).id as number;
      const milestone = (backlogId: number, number: number) =>
        backlogs.saveMilestone({ backlogId, number, title: `T${number}`, goal: '', status: 'active', createdAt: NOW });
      const [shopOne, shopTwo, blogOne] = [
        await milestone(shop, 1),
        await milestone(shop, 2),
        await milestone(blog, 1),
      ];
      await backlogs.saveRequirement({ milestoneId: shopTwo.id as number, ref: 'M2.R1', text: 'b', status: 'open' });
      await backlogs.saveRequirement({ milestoneId: blogOne.id as number, ref: 'M1.R1', text: 'c', status: 'open' });
      await backlogs.saveRequirement({ milestoneId: shopOne.id as number, ref: 'M1.R1', text: 'a', status: 'open' });
      const own = { depends: [] as string[], covers: [] as string[], merged: {}, status: 'waiting' as const };
      await backlogs.saveTask(task(shop, 'shop-a', { ...own, position: 1 }));
      await backlogs.saveTask(task(shop, 'shop-b', { ...own, depends: ['shop-a'], chained: ['shop-a'], position: 2 }));
      await backlogs.saveTask(task(shop, 'shop-c', { ...own, depends: ['shop-a', 'shop-b'], position: 3 }));
      await backlogs.saveTask(task(blog, 'blog-a', { ...own, position: 1 }));
      await backlogs.saveTask(task(blog, 'blog-b', { ...own, depends: ['blog-a', 'shop-a'], position: 2 }));
      await startRun(db, 'shop-a-1');
      await startRun(db, 'blog-a-1');
      const manager = db.app.get(DataSource).manager;
      const epic = (await db.app.get(RunRepository).findRun('shop-a-1')) as RunEntity;
      const copy = (key: string, parentRunId: number | null): Promise<RunEntity> =>
        manager.save(RunEntity, { ...epic, id: undefined, key, backlogId: null, taskId: null, parentRunId });
      const subtask = await copy('part-1', epic.id);
      await copy('part-2', subtask.id);
      await copy('part-3', subtask.id);
      return { shop, blog };
    }

    it('reads the tasks of all backlogs in two statements, as tasks(id) gives them for each', () =>
      withBacklogs(async (backlogs, db) => {
        const { shop, blog } = await twoBacklogs(backlogs, db);
        const meter = meterDatabase(db.app.get(DataSource));
        const open = [...(await backlogs.milestonesIn('all')).values()].flatMap((list) =>
          list.map((one) => one.id as number),
        );

        const all = await meter.measure(() => backlogs.passTasks('all', open));
        const some = await meter.measure(() => backlogs.passTasks([blog], open));

        expect(all.statements).toBe(2);
        expect(all.result.tasks).toEqual([...(await backlogs.tasks(shop)), ...(await backlogs.tasks(blog))]);
        expect(all.result.rows.map((row) => row.key)).toEqual(all.result.tasks.map((found) => found.key));
        expect(all.result.tasks.find((found) => found.slug === 'shop-b')).toMatchObject({
          depends: ['shop-a'],
          chained: ['shop-a'],
        });
        expect(all.result.tasks.find((found) => found.slug === 'blog-b')).toMatchObject({
          depends: ['blog-a', 'shop-a'],
        });
        expect(some.result.tasks).toEqual(await backlogs.tasks(blog));
        expect(await backlogs.passTasks([], open)).toEqual({ tasks: [], rows: [] });
        expect(some.sources).not.toEqual(all.sources);
      }));

    it('reads the runs of the given tasks and every part below them in one statement', () =>
      withBacklogs(async (backlogs, db) => {
        const { blog } = await twoBacklogs(backlogs, db);
        const meter = meterDatabase(db.app.get(DataSource));
        const runs = db.app.get(RunRepository);

        const all = await meter.measure(() => backlogs.passRuns(['shop-a-1', 'blog-a-1', 'shop-c-1'], 'all'));
        const own = await meter.measure(() => backlogs.passRuns(['shop-a-1', 'blog-a-1'], [blog]));

        expect(all.statements).toBe(1);
        expect(all.result.map((run) => run.key).sort()).toEqual([
          'blog-a-1',
          'part-1',
          'part-2',
          'part-3',
          'shop-a-1',
          'shop-c-1',
        ]);
        // Another backlog's task and the parts of a task outside the scope are not read.
        expect(own.result.map((run) => run.key)).toEqual(['blog-a-1']);
        expect(all.sources).not.toEqual(own.sources);
        const epic = all.result.find((run) => run.key === 'shop-a-1')?.id as number;
        expect((await runs.childRuns({ id: epic })).map((run) => run.key)).toEqual(['part-1']);
        expect(all.result.find((run) => run.key === 'part-2')?.parentRunId).toBe(
          all.result.find((run) => run.key === 'part-1')?.id,
        );
        expect(await backlogs.passRuns([], 'all')).toEqual([]);
      }));

    it('reads the backlogs, milestones, requirements and stored event keys of several backlogs at once', () =>
      withBacklogs(async (backlogs, db) => {
        const { shop, blog } = await twoBacklogs(backlogs, db);
        await backlogs.recordEvent(shop, 'k1', 'main-red', {});
        await backlogs.recordEvent(blog, 'k2', 'main-red', {});
        const meter = meterDatabase(db.app.get(DataSource));

        const found = await meter.measure(() => backlogs.backlogsOf([blog, shop]));
        const milestones = await meter.measure(() => backlogs.milestonesIn('all'));
        const requirements = await meter.measure(() => backlogs.requirementsOf([shop, blog]));
        const known = await meter.measure(() =>
          backlogs.knownEventKeys([
            { backlogId: shop, key: 'k1' },
            { backlogId: shop, key: 'k2' },
            { backlogId: blog, key: 'k2' },
            { backlogId: blog, key: 'k3' },
          ]),
        );

        expect([found.statements, milestones.statements, requirements.statements, known.statements]).toEqual([
          1, 1, 1, 1,
        ]);
        expect(found.result.map((backlog) => backlog.id)).toEqual([shop, blog]);
        expect(milestones.result.get(shop)).toEqual(await backlogs.milestones(shop));
        expect(milestones.result.get(blog)).toEqual(await backlogs.milestones(blog));
        expect((await backlogs.milestonesIn([blog])).get(shop)).toBeUndefined();
        expect(requirements.result.get(shop)).toEqual(await backlogs.requirements(shop));
        expect(requirements.result.get(blog)).toEqual(await backlogs.requirements(blog));
        expect(known.result).toEqual(
          new Map([
            [shop, new Set(['k1'])],
            [blog, new Set(['k2'])],
          ]),
        );
        expect(await backlogs.backlogsOf([])).toEqual([]);
        expect((await backlogs.knownEventKeys([])).size).toBe(0);
      }));
  });

  it('hides a backlog marked as deleted from every list, lookup and open check, and refuses its planned start', () =>
    withBacklogs(async (backlogs, db) => {
      const open = await backlogs.saveBacklog({
        name: 'swarmloop',
        owner: 'ada',
        repositories: ['web'],
        mergeMode: 'ok',
        paused: false,
        createdAt: NOW,
      });
      const read = await backlogs.findBacklog('swarmloop');
      const saved = await backlogs.saveTask(task(open.id as number, 'one'));

      await backlogs.markDeleting(open);

      expect(await backlogs.listBacklogs()).toEqual([]);
      expect(await backlogs.backlogsOf([open.id as number])).toEqual([]);
      expect(await backlogs.findBacklog('swarmloop')).toBeNull();
      expect(await backlogs.isOpen(open.id as number)).toBe(false);
      expect(await backlogs.storedBacklog('swarmloop')).toEqual({ record: open, deleting: true });
      expect(await backlogs.storedBacklogs()).toEqual([{ record: open, deleting: true }]);
      expect(
        await db.app
          .get(RunRepository)
          .changeUnlessBacklogPaused(saved.key as string, (run) => void (run.prompt = 'new')),
      ).toBeNull();

      await backlogs.saveBacklog({ ...(read as BacklogRecord), paused: false });
      expect(await backlogs.storedBacklog('swarmloop')).toMatchObject({ deleting: true });
      expect(await backlogs.isOpen(open.id as number)).toBe(false);
    }));
});
