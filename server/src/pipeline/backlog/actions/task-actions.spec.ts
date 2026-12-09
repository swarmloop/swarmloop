import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { backlogMessageKey } from '../../../history/backlog/message-key';
import { REASON, SKIPPED_NOTE } from '../../../contract/states/run-state';
import type { RunEntity } from '../../../history/entities';
import { storedState, writeRunState } from '../../../history/run-state';
import { OPEN_ITEM_KINDS, openItems } from '../../../steps/shared/questions/open-items';
import { actionsHarness, backlogHarness } from '../main/backlog.spec-helpers';

type Harness = Awaited<ReturnType<typeof actionsHarness>>;

async function withActions(body: (harness: Harness) => Promise<void>) {
  const harness = await actionsHarness();
  try {
    await harness.actions.createBacklog('ada', { name: 'shop', repositories: ['web', 'server'], mergeMode: 'green' });
    await body(harness);
  } finally {
    await harness.close();
  }
}

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Title ${id}`,
  description: `Do ${id}`,
  repositories: ['web'],
  files: [`${id}.ts`],
  ...extra,
});

async function tasksOf(harness: Harness) {
  const backlog = (await harness.backlogs.findBacklog('shop')) as { id: number };
  return harness.backlogs.tasks(backlog.id);
}

/** The run of a task leaves the wait for the backlog: the start command has taken it. */
async function startRun(harness: Harness, key: string) {
  await harness.runs.change(key, (run) => writeRunState(run, { status: 'waiting' }));
}

/** Adds a task and starts its run; returns the run's key. */
async function started(harness: Harness, slug: string) {
  await harness.actions.addTasks('ada', 'shop', [task(slug)]);
  const record = (await tasksOf(harness)).find((other) => other.slug === slug)!;
  await startRun(harness, record.key);
  return record.key;
}

describe('task actions', () => {
  it('adds tasks at the end of the plan order and chains the ones that share a file, keeping outside depends', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('base', { files: ['x.ts'] })]);
      await harness.actions.addTasks('ada', 'shop', [
        task('one', { files: ['a.ts'], depends: ['base'] }),
        task('two', { files: ['a.ts'] }),
        task('three', { files: ['b.ts'] }),
      ]);
      const tasks = await tasksOf(harness);
      expect(tasks.map((record) => record.slug)).toEqual(['base', 'one', 'two', 'three']);
      expect(tasks.map((record) => record.position)).toEqual([1, 2, 3, 4]);
      expect(tasks.map((record) => record.depends)).toEqual([[], ['base'], ['one'], []]);
      expect(tasks[2]).toMatchObject({ madeBy: 'person', status: 'waiting', runKey: null, milestoneId: null });
    }));

  it('refuses a batch whose shared-file chain would close a cycle through a requirement, and writes nothing', () =>
    withActions(async (harness) => {
      const backlog = (await harness.backlogs.findBacklog('shop')) as { id: number };
      const milestone = await harness.backlogs.saveMilestone({
        backlogId: backlog.id,
        number: 1,
        title: 'M1',
        goal: '',
        status: 'active',
        createdAt: '2026-11-12T10:00:00Z',
      });
      await harness.backlogs.saveRequirement({
        milestoneId: milestone.id as number,
        ref: 'M1.R1',
        text: 'one',
        status: 'open',
      });
      await expect(
        harness.actions.addTasks('ada', 'shop', [
          task('a', { files: ['x.ts'], depends: ['M1.R1'] }),
          task('b', { files: ['x.ts'], covers: ['M1.R1'] }),
        ]),
      ).rejects.toThrow('circle');
      expect(await tasksOf(harness)).toEqual([]);
    }));

  it('chains an added task behind a running task that shares a file, and shows why in the decisions', () =>
    withActions(async (harness) => {
      await started(harness, 'live');
      const view = await harness.actions.addTasks('ada', 'shop', [task('next', { files: ['live.ts', 'other.ts'] })]);
      expect((await tasksOf(harness)).map((record) => record.depends)).toEqual([[], ['live']]);
      expect(view.tasks[1].files).toEqual(['live.ts', 'other.ts']);
      expect(view.decisions).toMatchObject([{ text: 'next depends on live: both change live.ts', who: 'ada' }]);
    }));

  it('chains a changed task that now shares a file, and the later task that shares its new file', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b'), task('c')]);
      const view = await harness.actions.changeTask('ada', 'shop', 'b', { files: ['a.ts', 'c.ts'] });
      const tasks = await tasksOf(harness);
      expect(tasks.map((record) => record.depends)).toEqual([[], ['a'], ['b']]);
      expect(tasks.map((record) => record.revision)).toEqual([0, 1, 1]);
      expect(view.decisions.map(({ text }) => text)).toEqual([
        'b depends on a: both change a.ts',
        'c depends on b: both change c.ts',
      ]);
    }));

  it('chains a task moved into a milestone before the items that share its file', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b')]);
      const stored = (await tasksOf(harness))[1];
      await harness.backlogs.saveTask({ ...stored, files: ['a.ts'] });
      const view = await harness.actions.moveItem('ada', 'shop', 'b', { milestone: 1 });
      expect((await tasksOf(harness)).map((record) => record.depends)).toEqual([['b'], []]);
      expect(view.decisions.map(({ text }) => text)).toEqual(['a depends on b: both change a.ts']);
    }));

  it('gives the depend to the task moved into a later milestone, never to the task of the active one', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'Two', goal: '' });
      await harness.actions.runBacklog('ada', 'shop');
      await harness.actions.addTasks('ada', 'shop', [task('old', { files: ['x.ts'] })]);
      await harness.actions.addTasks('ada', 'shop', [task('now', { milestone: 1, files: ['x.ts'] })]);
      await harness.actions.moveItem('ada', 'shop', 'old', { milestone: 2 });
      expect((await tasksOf(harness)).map((record) => [record.slug, record.depends])).toEqual([
        ['old', ['now']],
        ['now', []],
      ]);
    }));

  it('never makes a task of the active milestone wait for a task of a queued one', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'Two', goal: '' });
      await harness.actions.runMilestone('ada', 'shop', 2);
      await harness.actions.runMilestone('ada', 'shop', 1);
      await harness.actions.addTasks('ada', 'shop', [task('queued', { milestone: 1, files: ['x.ts'] })]);
      await harness.actions.addTasks('ada', 'shop', [task('active', { milestone: 2, files: ['x.ts'] })]);
      expect((await tasksOf(harness)).map((record) => [record.slug, record.depends])).toEqual([
        ['queued', ['active']],
        ['active', []],
      ]);
    }));

  it('adds an edge to a task that has not started and never to a started one that is later in the plan', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('early'), task('late')]);
      const late = (await tasksOf(harness))[1];
      await harness.backlogs.saveTask({ ...late, files: ['early.ts'] });
      await startRun(harness, late.key);
      await harness.actions.addTasks('ada', 'shop', [task('third', { files: ['early.ts'] })]);
      expect((await tasksOf(harness)).map((record) => [record.slug, record.depends])).toEqual([
        ['early', ['late']],
        ['late', []],
        ['third', ['early']],
      ]);
      expect((await tasksOf(harness))[0].revision).toBe(1);
    }));

  it('refuses a task with no files, for an add and a change, and writes nothing', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.addTasks('ada', 'shop', [task('one')]);
      const [stored] = await tasksOf(harness);
      await harness.backlogs.saveTask({ ...stored, files: [] });
      const before = await harness.actionEvents('shop');
      const words = (slug: string) => `task ${slug} has no file to change`;
      await expect(harness.actions.addTasks('ada', 'shop', [task('two', { files: [] })])).rejects.toThrow(words('two'));
      await expect(harness.actions.changeTask('ada', 'shop', 'one', { title: 'New' })).rejects.toThrow(words('one'));
      await expect(harness.actions.changeTask('ada', 'shop', 'one', { milestone: 1 })).rejects.toThrow(words('one'));
      await expect(harness.actions.changeTask('ada', 'shop', 'one', { files: [] })).rejects.toThrow(
        BadRequestException,
      );
      expect((await tasksOf(harness)).map((record) => record.slug)).toEqual(['one']);
      expect(await harness.actionEvents('shop')).toEqual(before);
    }));

  it('refuses invalid scope, ids and statuses and writes nothing', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('base')]);
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.acceptMilestone('ada', 'shop', 1).catch(() => undefined);
      const before = await harness.actionEvents('shop');
      const refused: [Promise<unknown>, unknown][] = [
        [
          harness.actions.addTasks('ada', 'shop', [task('ok'), task('bad', { repositories: ['docs'] })]),
          BadRequestException,
        ],
        [harness.actions.addTasks('ada', 'shop', [task('Bad Id')]), BadRequestException],
        [harness.actions.addTasks('ada', 'shop', [task('base')]), ConflictException],
        [harness.actions.addTasks('ada', 'shop', [task('ok', { depends: ['ghost'] })]), BadRequestException],
        [harness.actions.addTasks('ada', 'shop', [task('ok', { covers: ['M1.R9'] })]), BadRequestException],
        [harness.actions.addTasks('ada', 'shop', [task('ok', { milestone: 9 })]), NotFoundException],
        [harness.actions.addTasks('ada', 'shop', []), BadRequestException],
        [harness.actions.addTasks(null, 'shop', [task('ok')]), Error],
        [harness.actions.changeTask('ada', 'shop', 'base', { depends: ['base'] }), BadRequestException],
        [harness.actions.changeTask('ada', 'shop', 'nope', {}), NotFoundException],
      ];
      for (const [call, error] of refused) await expect(call).rejects.toThrow(error as never);
      expect((await tasksOf(harness)).map((record) => record.slug)).toEqual(['base']);
      expect(await harness.actionEvents('shop')).toEqual(before);
    }));

  it('changes a task that has not started and refuses a started one', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.addTasks('ada', 'shop', [task('one')]);
      await harness.actions.changeTask('ada', 'shop', 'one', {
        title: 'New',
        repositories: ['server'],
        files: ['f.ts'],
        proof: ['f.spec.ts'],
        milestone: 1,
      });
      expect((await tasksOf(harness))[0]).toMatchObject({
        title: 'New',
        repositories: ['server'],
        files: ['f.ts'],
        proof: ['f.spec.ts'],
        description: 'Do one',
      });
      expect((await tasksOf(harness))[0].milestoneId).not.toBeNull();

      await started(harness, 'two');
      await expect(harness.actions.changeTask('ada', 'shop', 'two', { title: 'No' })).rejects.toThrow(
        'two has started: its run takes changes through its own planner',
      );
      expect((await tasksOf(harness))[1].title).toBe('Title two');
    }));

  it('takes a dependency added alone to a started task, and refuses any other change of it', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('fix', { files: ['fix.ts'] })]);
      await harness.actions.addTasks('ada', 'shop', [task('base', { files: ['base.ts'] })]);
      await started(harness, 'two');
      const before = (await tasksOf(harness)).find((record) => record.slug === 'two')!;

      await harness.actions.changeTask('ada', 'shop', 'two', { depends: ['fix'] });
      const after = (await tasksOf(harness)).find((record) => record.slug === 'two')!;
      expect(after.depends).toEqual(['fix']);
      expect(after.revision).toBeGreaterThan(before.revision ?? 0);

      const refused = 'two has started: its run takes changes through its own planner';
      await expect(harness.actions.changeTask('ada', 'shop', 'two', { depends: [] })).rejects.toThrow(refused);
      await expect(harness.actions.changeTask('ada', 'shop', 'two', { title: 'No' })).rejects.toThrow(refused);
      await expect(
        harness.actions.changeTask('ada', 'shop', 'two', { depends: ['fix', 'base'], position: 0 }),
      ).rejects.toThrow(refused);
      expect((await tasksOf(harness)).find((record) => record.slug === 'two')!.depends).toEqual(['fix']);
    }));

  it('deletes a task that has not started, and refuses a started one, which is skipped instead', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('gone')]);
      await harness.actions.deleteTask('ada', 'shop', 'gone');
      expect(await tasksOf(harness)).toEqual([]);

      await started(harness, 'live');
      await expect(harness.actions.deleteTask('ada', 'shop', 'live')).rejects.toThrow(
        'live has started: skip it instead',
      );
      await harness.actions.skipTask('ada', 'shop', 'live');
      expect((await tasksOf(harness))[0].status).toBe('skipped');
    }));

  describe('attachments', () => {
    const upload = (harness: Harness, name: string) => harness.files.stage(name, Buffer.from(name));

    it('sets them when a task is added and shows them under the task owner before a run', () =>
      withActions(async (harness) => {
        const mockup = await upload(harness, 'mockup.png');
        const view = await harness.actions.addTasks('ada', 'shop', [task('one', { attachments: [mockup.id] })]);
        const [saved] = await tasksOf(harness);
        expect(saved.attachments).toEqual([mockup]);
        expect(harness.files.names(saved.key)).toEqual(['mockup.png']);
        expect(view.tasks[0].attachments).toEqual([{ ...mockup, path: `/files/${saved.key}/attachments/mockup.png` }]);
      }));

    it('replaces the list on a change, keeps the ids it holds and removes the dropped files', () =>
      withActions(async (harness) => {
        const first = await upload(harness, 'a.png');
        const second = await upload(harness, 'b.png');
        const third = await upload(harness, 'c.png');
        await harness.actions.addTasks('ada', 'shop', [task('one', { attachments: [first.id, second.id] })]);
        const [before] = await tasksOf(harness);
        await harness.actions.changeTask('ada', 'shop', 'one', { attachments: [second.id, third.id] });
        const [after] = await tasksOf(harness);
        expect(after.attachments).toEqual([second, third]);
        expect(harness.files.names(before.key)).toEqual(['b.png', 'c.png']);
        await harness.actions.changeTask('ada', 'shop', 'one', { title: 'Same files' });
        expect((await tasksOf(harness))[0].attachments).toEqual([second, third]);
      }));

    it('puts a file a person sent in the chat on a task and leaves it in the chat', () =>
      withActions(async (harness) => {
        const backlog = (await harness.backlogs.findBacklog('shop')) as { id: number };
        const sent = await upload(harness, 'sent.png');
        await harness.files.claim(backlogMessageKey(backlog.id), [sent.id]);
        await harness.actions.addTasks('ada', 'shop', [task('one', { attachments: [sent.id] })]);
        const [saved] = await tasksOf(harness);
        expect(saved.attachments).toEqual([sent]);
        expect(harness.files.names(saved.key)).toEqual(['sent.png']);
        expect(harness.files.names(backlogMessageKey(backlog.id))).toEqual(['sent.png']);
      }));

    it('refuses an upload that is not known and changes nothing', () =>
      withActions(async (harness) => {
        const known = await upload(harness, 'a.png');
        await harness.actions.addTasks('ada', 'shop', [task('one', { attachments: [known.id] })]);
        await expect(
          harness.actions.changeTask('ada', 'shop', 'one', { attachments: ['0'.repeat(32)] }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect((await tasksOf(harness))[0].attachments).toEqual([known]);
      }));

    it('refuses a change once the task has a run, with the plain reason, and keeps the files', () =>
      withActions(async (harness) => {
        const known = await upload(harness, 'a.png');
        const extra = await upload(harness, 'b.png');
        await harness.actions.addTasks('ada', 'shop', [task('one', { attachments: [known.id] })]);
        const [record] = await tasksOf(harness);
        await startRun(harness, record.key);
        await expect(harness.actions.changeTask('ada', 'shop', 'one', { attachments: [extra.id] })).rejects.toThrow(
          'one has started: its run takes changes through its own planner',
        );
        expect(harness.files.names(record.key)).toEqual(['a.png']);
        const view = await harness.queries.view('shop');
        expect(view.tasks[0].attachments[0].path).toBe(`/files/${record.key}/attachments/a.png`);
      }));

    it('claims nothing when a change is refused for a stale revision', () =>
      withActions(async (harness) => {
        const known = await upload(harness, 'a.png');
        const extra = await upload(harness, 'b.png');
        await harness.actions.addTasks('ada', 'shop', [task('one', { attachments: [known.id] })]);
        const [record] = await tasksOf(harness);
        await expect(
          harness.actions.changeTask('ada', 'shop', 'one', { attachments: [extra.id], expectedRevision: 9 }),
        ).rejects.toThrow();
        expect(harness.files.names(record.key)).toEqual(['a.png']);
        expect((await tasksOf(harness))[0].attachments).toEqual([known]);
      }));

    it('removes files only once a planner turn has committed, so a turn that is only checked loses none', () =>
      withActions(async (harness) => {
        const first = await upload(harness, 'a.png');
        const second = await upload(harness, 'b.png');
        await harness.actions.addTasks('ada', 'shop', [task('one', { attachments: [first.id, second.id] })]);
        await harness.actions.addTasks('ada', 'shop', [task('two', { attachments: [] })]);
        const [one] = await tasksOf(harness);
        const key = one.key;
        const afterCommit: (() => Promise<void>)[] = [];
        await harness.backlogs.transaction(async (writers) => {
          const context = { turn: 't1', writers, afterCommit };
          await harness.actions.changeTask('planner', 'shop', 'one', { attachments: [second.id] }, context);
          await harness.actions.deleteTask('planner', 'shop', 'two', context);
        });
        expect(harness.files.names(key)).toEqual(['a.png', 'b.png']);
        for (const run of afterCommit) await run();
        expect(harness.files.names(key)).toEqual(['b.png']);
      }));

    it('refuses attachments that are not a list of ids', () =>
      withActions(async (harness) => {
        await harness.actions.addTasks('ada', 'shop', [task('one')]);
        await expect(
          harness.actions.changeTask('ada', 'shop', 'one', { attachments: 'a.png' as unknown as string[] }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }));

    it('removes the files of a task that is deleted before it starts', () =>
      withActions(async (harness) => {
        const known = await upload(harness, 'a.png');
        await harness.actions.addTasks('ada', 'shop', [task('one', { attachments: [known.id] })]);
        const [record] = await tasksOf(harness);
        await harness.actions.deleteTask('ada', 'shop', 'one');
        expect(harness.files.names(record.key)).toEqual([]);
      }));
  });

  it('adds a task as one planned run with its title, prompt, slug, position and dependencies, and writes nothing to backlog_tasks', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [
        task('base', { files: ['x.ts'] }),
        task('next', { files: ['y.ts'], depends: ['base'] }),
      ]);

      const runs = await harness.query(
        `SELECT key, title, prompt, task_id, position, state, current_step, attachments_owner FROM runs ORDER BY position`,
      );
      expect(runs).toMatchObject([
        { title: 'Title base', prompt: 'Do base', task_id: 'base', position: 1, state: 'waiting' },
        { title: 'Title next', prompt: 'Do next', task_id: 'next', position: 2, state: 'waiting' },
      ]);
      expect(runs.map((run) => run.attachments_owner)).toEqual(runs.map((run) => run.key));
      expect(runs.map((run) => run.key)).toEqual([expect.stringMatching(/^base-/), expect.stringMatching(/^next-/)]);
      expect(await harness.query('SELECT run_id, depends_on_run_id FROM run_dependencies')).toEqual([
        { run_id: expect.any(Number), depends_on_run_id: expect.any(Number) },
      ]);
      expect(await harness.query('SELECT COUNT(*) AS n FROM backlog_tasks')).toEqual([{ n: 0 }]);
      expect((await tasksOf(harness)).map((record) => record.depends)).toEqual([[], ['base']]);
    }));

  it('links a task to one added after it in the same batch', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [
        task('first', { files: ['x.ts'], depends: ['second'] }),
        task('second', { files: ['y.ts'] }),
      ]);
      expect(await harness.query('SELECT COUNT(*) AS n FROM run_dependencies')).toEqual([{ n: 1 }]);
      expect((await tasksOf(harness)).map((record) => record.depends)).toEqual([['second'], []]);
    }));

  it('deletes the run of a task that has not started, with its dependency rows', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('base'), task('next', { depends: ['base'] })]);
      await harness.actions.deleteTask('ada', 'shop', 'base');

      expect(await harness.query('SELECT task_id FROM runs')).toEqual([{ task_id: 'next' }]);
      expect(await harness.query('SELECT COUNT(*) AS n FROM run_dependencies')).toEqual([{ n: 0 }]);
    }));

  it('skips a task that has not started by marking its run done with SKIPPED, and does not stop anything', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('idle')]);
      const [record] = await tasksOf(harness);

      await harness.actions.skipTask('ada', 'shop', 'idle');

      expect(storedState((await harness.runs.findRun(record.key)) as RunEntity)).toMatchObject({
        state: 'done',
        outcome: 'skipped',
        reason: { code: REASON.skipped, message: SKIPPED_NOTE },
      });
      expect((await tasksOf(harness))[0]).toMatchObject({ status: 'skipped', key: record.key });
      expect(harness.stops).toEqual([]);
    }));

  it('deletes a task that was skipped before it started', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('idle')]);
      await harness.actions.skipTask('ada', 'shop', 'idle');
      expect((await tasksOf(harness))[0]).toMatchObject({ status: 'skipped', runKey: null });

      await harness.actions.deleteTask('ada', 'shop', 'idle');

      expect(await tasksOf(harness)).toEqual([]);
      expect(await harness.query('SELECT COUNT(*) AS n FROM runs')).toEqual([{ n: 0 }]);
    }));

  it('records the description a change replaced and the one it wrote, and only when the description changes', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('one')]);
      await harness.actions.changeTask('ada', 'shop', 'one', { title: 'Renamed' });
      await harness.actions.changeTask('ada', 'shop', 'one', { description: 'Do it better' });

      const changes = (await harness.actionEvents('shop')).filter((event) => event.facts.action === 'change task');
      expect(changes.map((event) => event.facts.before)).toEqual([undefined, 'Do one']);
      expect(changes.map((event) => event.facts.after)).toEqual([undefined, 'Do it better']);
    }));

  it('moves the revision of a task by each change and refuses a change or a delete that read an older one', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('one')]);
      const view = await harness.actions.changeTask('ada', 'shop', 'one', { title: 'First', expectedRevision: 0 });
      expect(view.tasks[0].revision).toBe(1);

      const stale = harness.actions.changeTask('ada', 'shop', 'one', { files: ['x.ts'], expectedRevision: 0 });
      await expect(stale).rejects.toThrow(ConflictException);
      await expect(stale).rejects.toThrow(
        'one changed since it was read: it is now revision 1; title: First; description: Do one; repositories: web',
      );
      await expect(harness.actions.deleteTask('ada', 'shop', 'one', undefined, 0)).rejects.toThrow(
        'one changed since it was read',
      );
      expect((await tasksOf(harness))[0]).toMatchObject({ title: 'First', files: ['one.ts'], revision: 1 });

      const second = await harness.actions.changeTask('ada', 'shop', 'one', { title: 'Second' });
      expect(second.tasks[0].revision).toBe(2);
      await expect(
        harness.actions.changeTask('ada', 'shop', 'one', { title: 'Bad', expectedRevision: -1 }),
      ).rejects.toThrow(BadRequestException);

      await harness.actions.deleteTask('ada', 'shop', 'one', undefined, 2);
      expect(await tasksOf(harness)).toEqual([]);
    }));

  it('moves the revision of a task when it is moved to a milestone', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.addTasks('ada', 'shop', [task('idea')]);
      const view = await harness.actions.moveItem('ada', 'shop', 'idea', { milestone: 1 });
      expect(view.tasks[0].revision).toBe(1);
    }));

  it('changes the position of a task and renumbers its group, in a milestone or among the items', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b'), task('c')]);
      const slugs = async () => (await tasksOf(harness)).sort((l, r) => l.position - r.position).map((t) => t.slug);

      await harness.actions.changeTask('ada', 'shop', 'c', { position: 0 });
      expect(await slugs()).toEqual(['c', 'a', 'b']);
      expect((await tasksOf(harness)).map((record) => record.position).sort()).toEqual([0, 1, 2]);

      await harness.actions.changeTask('ada', 'shop', 'a', { milestone: 1, position: 0 });
      await harness.actions.changeTask('ada', 'shop', 'b', { milestone: 1, position: 0 });
      const inMilestone = (await tasksOf(harness)).filter((record) => record.milestoneId !== null);
      expect(inMilestone.sort((l, r) => l.position - r.position).map((record) => record.slug)).toEqual(['b', 'a']);
      expect(inMilestone.map((record) => record.position).sort()).toEqual([0, 1]);
    }));

  it('chains again on the new positions: a task moved first with a shared file goes ahead of the one that shares it', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a', { files: ['x.ts'] }), task('b', { files: ['y.ts'] })]);
      await harness.actions.changeTask('ada', 'shop', 'b', { files: ['x.ts'], position: 0 });
      const tasks = await tasksOf(harness);
      expect(tasks.find((record) => record.slug === 'a')?.depends).toEqual(['b']);
      expect(tasks.find((record) => record.slug === 'b')?.depends).toEqual([]);
    }));

  it('refuses a drop above a task it depends on, and a dependency dropped below its dependent, and writes nothing', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('f95'), task('f121', { depends: ['f95'] })]);
      await expect(harness.actions.changeTask('ada', 'shop', 'f121', { position: 0 })).rejects.toThrow(
        new ConflictException('f121 waits for f95: it stays below it'),
      );
      await expect(harness.actions.changeTask('ada', 'shop', 'f95', { position: 1 })).rejects.toThrow(
        'f121 waits for f95: it stays below it',
      );
      expect((await tasksOf(harness)).map((record) => [record.slug, record.position, record.revision])).toEqual([
        ['f95', 1, 0],
        ['f121', 2, 0],
      ]);
    }));

  it('refuses a position change that read an older revision, with the task as it is now', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b')]);
      await harness.actions.changeTask('ada', 'shop', 'b', { title: 'Second' });
      await expect(
        harness.actions.changeTask('ada', 'shop', 'b', { position: 0, expectedRevision: 0 }),
      ).rejects.toThrow('b changed since it was read: it is now revision 1; title: Second');
      expect((await tasksOf(harness)).map((record) => record.slug)).toEqual(['a', 'b']);
    }));

  it('stops the run of a running task before it marks the task skipped', () =>
    withActions(async (harness) => {
      const key = await started(harness, 'live');
      await harness.actions.addTasks('ada', 'shop', [task('idle')]);

      await harness.actions.skipTask('ada', 'shop', 'live');
      expect(harness.stops).toEqual([`stop ${key}`]);
      expect((await tasksOf(harness)).map((record) => record.status)).toEqual(['skipped', 'waiting']);

      await harness.actions.skipTask('ada', 'shop', 'idle');
      expect(harness.stops).toEqual([`stop ${key}`]);
      await expect(harness.actions.skipTask('ada', 'shop', 'idle')).rejects.toThrow(ConflictException);
    }));

  it('ends the run of a started task as skipped and closes its open question with the skip as the reason', () =>
    withActions(async (harness) => {
      const key = await started(harness, 'live');
      const run = await harness.runs.change(key, (row) => {
        row.currentStep = 'research';
      });
      const { documents } = harness;
      await documents.putDocument(run, 'questions', '- which one?\n');

      await harness.actions.skipTask('ada', 'shop', 'live');

      const ended = (await harness.runs.findRun(key)) as RunEntity;
      expect(storedState(ended)).toMatchObject({
        state: 'done',
        outcome: 'skipped',
        reason: { code: REASON.skipped, message: SKIPPED_NOTE },
      });
      const stored = await documents.latestDocuments([ended.id], [...OPEN_ITEM_KINDS]);
      expect(openItems(ended, stored, []).map((item) => [item.id, item.answer])).toEqual([
        ['which one?', SKIPPED_NOTE],
      ]);
    }));

  it('leaves the run of a skipped task that is ready to merge as it is', () =>
    withActions(async (harness) => {
      const key = await started(harness, 'live');
      await harness.runs.change(key, (row) => writeRunState(row, { status: 'done' }));

      await harness.actions.skipTask('ada', 'shop', 'live');

      expect(storedState((await harness.runs.findRun(key)) as RunEntity).state).toBe('waiting');
      expect(harness.stops).toEqual([]);
    }));

  it('sets merge_ok on a started task that waits for the OK, once', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('idle')]);
      await expect(harness.actions.mergeTask('ada', 'shop', 'idle')).rejects.toThrow(ConflictException);
      await started(harness, 'live');
      await harness.actions.mergeTask('ada', 'shop', 'live');
      expect((await tasksOf(harness))[1].mergeOk).toBe(true);
      await expect(harness.actions.mergeTask('ada', 'shop', 'live')).rejects.toThrow(ConflictException);
    }));

  it('leaves the merge OK to the owner and writes nothing for another login', () =>
    withActions(async (harness) => {
      await started(harness, 'live');
      const before = await harness.actionEvents('shop');
      await expect(harness.actions.mergeTask('bob', 'shop', 'live')).rejects.toThrow(ForbiddenException);
      expect((await tasksOf(harness))[0].mergeOk).toBe(false);
      expect(await harness.actionEvents('shop')).toEqual(before);
    }));

  it('refuses a task in a milestone or run now with no repository, and lets an item wait without one', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await expect(
        harness.actions.addTasks('ada', 'shop', [task('bare', { repositories: [], milestone: 1 })]),
      ).rejects.toThrow(BadRequestException);
      await harness.actions.addItem('ada', 'shop', { id: 'idea', title: 'Idea', description: 'Think' });
      await expect(harness.actions.runTaskNow('ada', 'shop', 'idea')).rejects.toThrow(BadRequestException);
      await expect(harness.actions.moveItem('ada', 'shop', 'idea', { milestone: 1 })).rejects.toThrow(
        BadRequestException,
      );
      await harness.actions.changeTask('ada', 'shop', 'idea', { repositories: ['web'], files: ['idea.ts'] });
      await harness.actions.moveItem('ada', 'shop', 'idea', { milestone: 1 });
      expect((await tasksOf(harness))[0].milestoneId).not.toBeNull();
    }));

  it('adds, moves and drops backlog items', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.addItem('ada', 'shop', { id: 'idea', title: 'Idea', description: 'Think' });
      expect((await tasksOf(harness))[0]).toMatchObject({
        milestoneId: null,
        repositories: [],
        covers: [],
        depends: [],
        madeBy: 'person',
      });
      await expect(
        harness.actions.addItem('ada', 'shop', { id: 'idea', title: 'x', description: 'y' }),
      ).rejects.toThrow(ConflictException);
      await expect(harness.actions.addItem('ada', 'shop', { id: 'new', title: ' ', description: 'y' })).rejects.toThrow(
        BadRequestException,
      );

      await harness.actions.changeTask('ada', 'shop', 'idea', { repositories: ['web'], files: ['idea.ts'] });
      await harness.actions.moveItem('ada', 'shop', 'idea', { milestone: 1 });
      expect((await tasksOf(harness))[0].milestoneId).not.toBeNull();
      await expect(harness.actions.moveItem('ada', 'shop', 'idea', { milestone: 5 })).rejects.toThrow(
        NotFoundException,
      );

      await harness.actions.dropItem('ada', 'shop', 'idea');
      expect(await tasksOf(harness)).toEqual([]);
      await started(harness, 'live');
      await expect(harness.actions.moveItem('ada', 'shop', 'live', { milestone: 1 })).rejects.toThrow(
        ConflictException,
      );
      await expect(harness.actions.dropItem('ada', 'shop', 'live')).rejects.toThrow(ConflictException);
    }));

  it('records every action with who and when', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('bob', 'shop', [task('one')]);
      await harness.actions.changeTask('bob', 'shop', 'one', { title: 'T' });
      await harness.actions.deleteTask('bob', 'shop', 'one');
      const events = (await harness.actionEvents('shop')).slice(1);
      expect(events.map((event) => event.facts.action)).toEqual(['add tasks', 'change task', 'delete task']);
      for (const event of events) expect(event.facts).toMatchObject({ who: 'bob' });
      for (const event of events) expect(event.facts.at).toBe(event.createdAt);
    }));
});

describe('run now', () => {
  it('is the owner only, and a scheduler tick then starts the task behind its dependencies', async () => {
    const harness = await backlogHarness();
    try {
      harness.setMain('web');
      const backlog = (await harness.seedBacklog('shop', { owner: 'ada' })) as { id: number };
      const milestone = (await harness.seedMilestone(backlog.id, 1, 'proposed')) as { id: number };
      await harness.seedTask(backlog.id, 'base', { milestoneId: milestone.id });
      await harness.seedTask(backlog.id, 'next', { milestoneId: milestone.id, depends: ['base'] });

      await expect(harness.actions.runTaskNow('bob', 'shop', 'next')).rejects.toThrow(ForbiddenException);
      await harness.tick();
      expect(harness.started()).toEqual([]);

      await harness.actions.runTaskNow('ada', 'shop', 'next');
      await harness.tick();
      expect(harness.started()).toEqual([]);
      expect((await harness.task(backlog.id, 'next')).runNow).toBe(true);

      await harness.actions.runTaskNow('ada', 'shop', 'base');
      await harness.tick();
      expect(harness.started()).toEqual(['base']);
    } finally {
      await harness.db.close();
    }
  });

  it('runs a task of an active milestone now', async () => {
    const harness = await backlogHarness();
    try {
      const backlog = (await harness.seedBacklog('shop')) as { id: number };
      const milestone = (await harness.seedMilestone(backlog.id, 1, 'active')) as { id: number };
      await harness.seedTask(backlog.id, 'one', { milestoneId: milestone.id });
      await harness.actions.runTaskNow('ada', 'shop', 'one');
      expect((await harness.task(backlog.id, 'one')).runNow).toBe(true);
    } finally {
      await harness.db.close();
    }
  });
});
