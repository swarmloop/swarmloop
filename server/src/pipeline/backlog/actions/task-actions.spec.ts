import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { backlogMessageKey } from '../../../history/backlog/message-key';
import type { BacklogTaskRecord } from '../../../history/backlog/writers';
import { REASON, SKIPPED_NOTE } from '../../../contract/states/run-state';
import type { RunEntity } from '../../../history/entities';
import { storedState, writeRunState } from '../../../history/run-state';
import { backgroundWork } from '../../../core/runtime/background-work';
import { OPEN_ITEM_KINDS, openItems } from '../../../steps/shared/questions/open-items';
import { backlogHarness } from '../main/backlog.spec-helpers';
import { started, startRun, task, tasksOf, withActions, type Harness } from './task-actions.spec-helpers';

describe('task actions', () => {
  it('chains an added task by its code files only, not by a doc file the docs list names', () =>
    withActions(async (harness) => {
      harness.docs.list = ['docs/'];
      const backlog = (await harness.backlogs.findBacklog('shop')) as { id: number };
      await harness.actions.addTasks('ada', 'shop', [task('one', { files: ['docs/x.md', 'one.ts'] })]);
      await harness.actions.addTasks('ada', 'shop', [task('doc', { files: ['docs/x.md'] })]);
      let [, added] = await tasksOf(harness);
      expect(added.depends).toEqual([]);
      expect(added.files).toEqual(['docs/x.md']);
      expect(await harness.backlogs.decisions(backlog.id)).toEqual([]);

      await harness.actions.addTasks('ada', 'shop', [task('both', { files: ['docs/x.md', 'one.ts'] })]);
      added = (await tasksOf(harness)).find((record) => record.slug === 'both')!;
      expect(added.depends).toEqual(['one']);
      expect((await harness.backlogs.decisions(backlog.id)).map((row) => row.text)).toEqual([
        'both depends on one: both change one.ts',
      ]);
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

  it('refuses a field of the wrong type, a missing title and an unknown field with the field named, and stores nothing', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('base')]);
      const before = await harness.actionEvents('shop');
      const wrong = { proof: '' as unknown as string[] };
      const refused: [() => Promise<unknown>, string][] = [
        [() => harness.actions.addTasks('ada', 'shop', [task('one', wrong)]), 'proof'],
        [() => harness.actions.addTasks('ada', 'shop', [{ ...task('one'), title: undefined } as never]), 'title'],
        [() => harness.actions.addTasks('ada', 'shop', [{ ...task('one'), colour: 'red' } as never]), 'colour'],
        [() => harness.actions.changeTask('ada', 'shop', 'base', wrong), 'proof'],
        [() => harness.actions.changeTask('ada', 'shop', 'base', { colour: 'red' } as never), 'colour'],
      ];
      for (const [call, field] of refused) {
        await expect(call()).rejects.toThrow(BadRequestException);
        await expect(call()).rejects.toThrow(field);
      }
      expect((await tasksOf(harness)).map((record) => ({ slug: record.slug, proof: record.proof }))).toEqual([
        { slug: 'base', proof: [] },
      ]);
      expect(await harness.actionEvents('shop')).toEqual(before);
    }));

  it('refuses invalid scope, ids and statuses and writes nothing', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('base')]);
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.acceptMilestone('ada', 'shop', 1).catch(() => undefined);
      const before = await harness.actionEvents('shop');
      const refused: [() => Promise<unknown>, unknown][] = [
        [
          () => harness.actions.addTasks('ada', 'shop', [task('ok'), task('bad', { repositories: ['docs'] })]),
          BadRequestException,
        ],
        [() => harness.actions.addTasks('ada', 'shop', [task('Bad Id')]), BadRequestException],
        [() => harness.actions.addTasks('ada', 'shop', [task('base')]), ConflictException],
        [() => harness.actions.addTasks('ada', 'shop', [task('ok', { depends: ['ghost'] })]), BadRequestException],
        [() => harness.actions.addTasks('ada', 'shop', [task('ok', { covers: ['M1.R9'] })]), BadRequestException],
        [() => harness.actions.addTasks('ada', 'shop', [task('ok', { milestone: 9 })]), NotFoundException],
        [() => harness.actions.addTasks('ada', 'shop', []), BadRequestException],
        [() => harness.actions.addTasks(null, 'shop', [task('ok')]), Error],
        [() => harness.actions.changeTask('ada', 'shop', 'base', { depends: ['base'] }), BadRequestException],
        [() => harness.actions.changeTask('ada', 'shop', 'nope', {}), NotFoundException],
      ];
      for (const [call, error] of refused) await expect(call()).rejects.toThrow(error as never);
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
      await expect(harness.actions.changeTask('ada', 'shop', 'two', { title: 'No' })).rejects.toThrow(refused);
      for (const other of [{ title: 'No' }, { files: ['a.ts'] }, { position: 0 }, { milestone: 1 }]) {
        await expect(
          harness.actions.changeTask('ada', 'shop', 'two', { depends: ['fix', 'base'], ...other }),
        ).rejects.toThrow(refused);
      }
      expect((await tasksOf(harness)).find((record) => record.slug === 'two')!.depends).toEqual(['fix']);
    }));

  it('takes one of two dependencies off a started task, keeps the other, and refuses a stale revision', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('fix', { files: ['fix.ts'] }), task('base')]);
      await started(harness, 'two');
      await harness.actions.changeTask('ada', 'shop', 'two', { depends: ['fix', 'base'] });
      const read = (await tasksOf(harness)).find((record) => record.slug === 'two')!;

      await harness.actions.changeTask('ada', 'shop', 'two', { depends: ['base'], expectedRevision: read.revision });
      expect((await tasksOf(harness)).find((record) => record.slug === 'two')!.depends).toEqual(['base']);

      await expect(
        harness.actions.changeTask('ada', 'shop', 'two', { depends: [], expectedRevision: read.revision }),
      ).rejects.toThrow();
      expect((await tasksOf(harness)).find((record) => record.slug === 'two')!.depends).toEqual(['base']);
      await expect(harness.actions.changeTask('ada', 'shop', 'two', { depends: ['ghost'] })).rejects.toThrow(
        BadRequestException,
      );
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
        const part = await harness.actions.addTasks('ada', 'shop', [task('one', { attachments: [mockup.id] })]);
        const [saved] = await tasksOf(harness);
        expect(saved.attachments).toEqual([mockup]);
        const owner = saved.attachmentsOwner as string;
        expect(owner).not.toBe(saved.key);
        expect(harness.files.names(owner)).toEqual(['mockup.png']);
        expect(harness.files.names(saved.key)).toEqual([]);
        expect(part.tasks.changed[0].attachments).toEqual([
          { ...mockup, path: `/files/${owner}/attachments/mockup.png` },
        ]);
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
        expect(harness.files.names(before.attachmentsOwner as string)).toEqual(['b.png', 'c.png']);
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
        expect(harness.files.names(saved.attachmentsOwner as string)).toEqual(['sent.png']);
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
        expect(harness.files.names(record.attachmentsOwner as string)).toEqual(['a.png']);
        const view = await harness.queries.view('shop', 'all');
        expect(view.tasks[0].attachments[0].path).toBe(`/files/${record.attachmentsOwner}/attachments/a.png`);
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
        expect(harness.files.names(record.attachmentsOwner as string)).toEqual(['a.png']);
        expect((await tasksOf(harness))[0].attachments).toEqual([known]);
      }));

    it('removes files only once a planner turn has committed, so a turn that is only checked loses none', () =>
      withActions(async (harness) => {
        const first = await upload(harness, 'a.png');
        const second = await upload(harness, 'b.png');
        await harness.actions.addTasks('ada', 'shop', [task('one', { attachments: [first.id, second.id] })]);
        await harness.actions.addTasks('ada', 'shop', [task('two', { attachments: [] })]);
        const [one] = await tasksOf(harness);
        const key = one.attachmentsOwner as string;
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

    describe('a picture of a run', () => {
      const PICTURE = 'drawn-home-390x844-light.png';
      const held = (key: string) => `${key}-${PICTURE}`;

      /** A started run that holds the picture in its own attachments; returns its key. */
      async function runWithPicture(harness: Harness) {
        const key = await started(harness, 'home');
        await harness.files.claim(key, [(await upload(harness, PICTURE)).id]);
        return key;
      }

      it('copies the picture into the task under the run key, and the run keeps its own', () =>
        withActions(async (harness) => {
          const key = await runWithPicture(harness);
          await harness.actions.addTasks('ada', 'shop', [task('one')]);
          await harness.actions.changeTask('ada', 'shop', 'one', { attachments: [`${key}:${PICTURE}`] });
          const one = (await tasksOf(harness)).find((record) => record.slug === 'one') as BacklogTaskRecord;
          expect(one.attachments).toEqual([{ id: held(key), name: held(key), size: Buffer.byteLength(PICTURE) }]);
          expect(harness.files.names(one.attachmentsOwner as string)).toEqual([held(key)]);
          expect(harness.files.names(key)).toEqual([PICTURE]);
        }));

      it('keeps a picture the task holds, also when the planner names it again', () =>
        withActions(async (harness) => {
          const key = await runWithPicture(harness);
          await harness.actions.addTasks('ada', 'shop', [task('one', { attachments: [`${key}:${PICTURE}`] })]);
          const [first] = (await tasksOf(harness)).filter((record) => record.slug === 'one');
          await harness.actions.changeTask('ada', 'shop', 'one', { attachments: [held(key), `${key}:${PICTURE}`] });
          const [after] = (await tasksOf(harness)).filter((record) => record.slug === 'one');
          expect(after.attachments).toEqual(first.attachments);
          expect(harness.files.names(after.attachmentsOwner as string)).toEqual([held(key)]);
        }));

      it('refuses a run or a file that is not there, or a name that is a path, and changes nothing', () =>
        withActions(async (harness) => {
          const key = await runWithPicture(harness);
          await harness.actions.addTasks('ada', 'shop', [task('one')]);
          const [record] = (await tasksOf(harness)).filter((other) => other.slug === 'one');
          for (const id of [`${key}:missing.png`, `no-such-run:${PICTURE}`, `${key}:../${PICTURE}`]) {
            await expect(harness.actions.changeTask('ada', 'shop', 'one', { attachments: [id] })).rejects.toThrow(
              `the file ${id} is not known. Send it again.`,
            );
          }
          const unknown = '0'.repeat(32);
          await expect(
            harness.actions.changeTask('ada', 'shop', 'one', { attachments: [`${key}:${PICTURE}`, unknown] }),
          ).rejects.toThrow(`the file ${unknown} is not known. Send it again.`);
          expect((await tasksOf(harness)).find((other) => other.slug === 'one')?.attachments).toEqual([]);
          expect(harness.files.names(record.attachmentsOwner as string)).toEqual([]);
        }));
    });

    it('removes the files of a task that is deleted before it starts', () =>
      withActions(async (harness) => {
        const known = await upload(harness, 'a.png');
        await harness.actions.addTasks('ada', 'shop', [task('one', { attachments: [known.id] })]);
        const [record] = await tasksOf(harness);
        const owner = record.attachmentsOwner as string;
        expect(harness.files.names(owner)).toEqual(['a.png']);
        await harness.actions.deleteTask('ada', 'shop', 'one');
        expect(harness.files.names(owner)).toEqual([]);
      }));
  });

  it('adds a task as one planned run with its title, prompt, slug, position and dependencies', () =>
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
      expect(runs.map((run) => run.attachments_owner)).toEqual([
        expect.stringMatching(/^backlog\.\d+\.task\./),
        expect.stringMatching(/^backlog\.\d+\.task\./),
      ]);
      expect(runs.map((run) => run.key)).toEqual([expect.stringMatching(/^base-/), expect.stringMatching(/^next-/)]);
      expect(await harness.query('SELECT run_id, depends_on_run_id FROM run_dependencies')).toEqual([
        { run_id: expect.any(Number), depends_on_run_id: expect.any(Number) },
      ]);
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
      const part = await harness.actions.deleteTask('ada', 'shop', 'base');

      expect(await harness.query('SELECT task_id FROM runs')).toEqual([{ task_id: 'next' }]);
      expect(await harness.query('SELECT COUNT(*) AS n FROM run_dependencies')).toEqual([{ n: 0 }]);
      // The task that waited for it is answered as a changed row, which waits for nothing now.
      expect(part.tasks.removed).toEqual(['base']);
      expect(part.tasks.changed.map((row) => [row.slug, row.waitsFor])).toEqual([['next', null]]);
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
      const part = await harness.actions.changeTask('ada', 'shop', 'one', { title: 'First', expectedRevision: 0 });
      expect(part.tasks.changed[0].revision).toBe(1);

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
      expect(second.tasks.changed[0].revision).toBe(2);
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
      const part = await harness.actions.moveItem('ada', 'shop', 'idea', { milestone: 1 });
      expect(part.tasks.changed[0].revision).toBe(1);
    }));

  it('changing a task answers the part with its row, its milestones and the action event, and no other task', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.addTasks('ada', 'shop', [task('one', { milestone: 1 }), task('two', { milestone: 1 })]);
      const part = await harness.actions.changeTask('ada', 'shop', 'one', { title: 'First' });
      expect(part.tasks.changed.map((row) => [row.slug, row.title])).toEqual([['one', 'First']]);
      expect(part.tasks.order).toEqual(['one', 'two']);
      expect(part.milestones.changed.map((milestone) => milestone.number)).toEqual([1]);
      expect(part.events.map((event) => [event.kind, event.facts.action])).toEqual([['action', 'change task']]);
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

  it("keeps the revisions of the tasks a move renumbers, and a person's change of one at its old revision applies", () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b'), task('c')]);

      await harness.actions.changeTask('ada', 'shop', 'a', { position: 2 });

      const ordered = (await tasksOf(harness)).sort((left, right) => left.position - right.position);
      expect(ordered.map((record) => [record.slug, record.position, record.revision])).toEqual([
        ['b', 0, 0],
        ['c', 1, 0],
        ['a', 2, 1],
      ]);

      await harness.actions.changeTask('ada', 'shop', 'b', { title: 'Second', expectedRevision: 0 });
      expect((await tasksOf(harness)).find((record) => record.slug === 'b')).toMatchObject({
        title: 'Second',
        revision: 1,
      });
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
      expect(harness.stops).toEqual([key]);
      expect((await tasksOf(harness)).map((record) => record.status)).toEqual(['skipped', 'waiting']);

      await harness.actions.skipTask('ada', 'shop', 'idle');
      expect(harness.stops).toEqual([key]);
      await expect(harness.actions.skipTask('ada', 'shop', 'idle')).rejects.toThrow(ConflictException);
    }));

  it('returns a skip of a run whose drive has not left at once, and ends the run once the drive leaves', () =>
    withActions(async (harness) => {
      const key = await started(harness, 'live');
      harness.drives.claim(key);

      await harness.actions.skipTask('ada', 'shop', 'live');
      await harness.taskRun.end(key);
      expect(storedState((await harness.runs.findRun(key)) as RunEntity).state).toBe('waiting');
      expect(harness.stops).toEqual([key]);

      harness.drives.leave(key);
      await backgroundWork.settled();
      const ended = (await harness.runs.findRun(key)) as RunEntity;
      expect(storedState(ended)).toMatchObject({ state: 'done', outcome: 'skipped' });
      expect(harness.stops).toEqual([key]);
    }));

  it('ends the started part of a skipped epic as skipped, never stopped, once its drive has left', () =>
    withActions(async (harness) => {
      const key = await started(harness, 'epic');
      const epic = (await harness.runs.findRun(key)) as RunEntity;
      const partKey = `${key}-part-a`;
      const part = await harness.runs.openSubtask(partKey, epic.id, 'part-a');
      harness.drives.claim(partKey);

      await harness.actions.skipTask('ada', 'shop', 'epic');
      expect(storedState((await harness.runs.findRun(key)) as RunEntity).state).toBe('done');
      expect(storedState((await harness.runs.findRun(partKey)) as RunEntity).state).toBe(storedState(part).state);

      harness.drives.leave(partKey);
      await backgroundWork.settled();
      const ended = (await harness.runs.findRun(partKey)) as RunEntity;
      expect(storedState(ended)).toMatchObject({ state: 'done', outcome: 'skipped' });
    }));

  it('ends a part of a skipped epic that is ready to merge as skipped too, so nothing of the epic stays open', () =>
    withActions(async (harness) => {
      const key = await started(harness, 'epic');
      const epic = (await harness.runs.findRun(key)) as RunEntity;
      const partKey = `${key}-part-b`;
      await harness.runs.openSubtask(partKey, epic.id, 'part-b');
      await harness.runs.change(partKey, (row) => writeRunState(row, { status: 'done' }));
      expect(storedState((await harness.runs.findRun(partKey)) as RunEntity).state).toBe('waiting');

      await harness.actions.skipTask('ada', 'shop', 'epic');
      await backgroundWork.settled();

      const ended = (await harness.runs.findRun(partKey)) as RunEntity;
      expect(storedState(ended)).toMatchObject({ state: 'done', outcome: 'skipped' });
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
