import { ForbiddenException } from '@nestjs/common';
import { settleActive } from './actions.spec-helpers';
import { putActive, startRun, task, tasksOf, withActions, type Harness } from './task-actions.spec-helpers';

/** A backlog of `ada` with `count` queued milestones. */
async function withMilestones(harness: Harness, count: number) {
  for (let index = 1; index <= count; index += 1) {
    await harness.actions.addMilestone('ada', 'shop', { title: `Part ${index}`, goal: '' });
  }
}

const numbers = async (harness: Harness) =>
  (await harness.queries.view('shop')).milestones.map((milestone) => milestone.number);
const statuses = async (harness: Harness) =>
  (await harness.queries.view('shop')).milestones.map((milestone) => milestone.status);
const links = async (harness: Harness) =>
  (await harness.queries.view('shop')).milestones.map((milestone) => milestone.queuedAfter);
const slugs = async (harness: Harness) => (await tasksOf(harness)).map((record) => record.slug);
const deleteEvents = async (harness: Harness) =>
  (await harness.actionEvents('shop')).filter((event) => event.facts.action === 'delete milestone');

describe('MilestoneDeletes', () => {
  it('deletes a queued milestone with its tasks, their attachments and an event', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 2);
      const sheet = await harness.files.stage('sheet.png', Buffer.from('sheet'));
      await harness.actions.addTasks('ada', 'shop', [
        task('one', { milestone: 2, attachments: [sheet.id] }),
        task('two', { milestone: 2 }),
        task('keep', { milestone: 1 }),
      ]);
      const owner = (await tasksOf(harness))[0].attachmentsOwner as string;
      expect(harness.files.names(owner)).toEqual(['sheet.png']);

      const part = await harness.actions.deleteMilestone('ada', 'shop', 2);

      expect(await numbers(harness)).toEqual([1]);
      expect(await slugs(harness)).toEqual(['keep']);
      expect(harness.files.names(owner)).toEqual([]);
      expect(part.milestones.order).toEqual(['1']);
      expect(part.tasks.removed.sort()).toEqual(['one', 'two']);
      expect(
        (await deleteEvents(harness)).map((event) => [event.facts.milestone, event.facts.tasks, event.facts.who]),
      ).toEqual([['M2', 'one, two', 'ada']]);
    }));

  it('links the queued milestones again without the one deleted from the middle of the queue', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 4);
      expect(await links(harness)).toEqual([null, 1, 2, 3]);

      await harness.actions.deleteMilestone('ada', 'shop', 3);

      expect(await numbers(harness)).toEqual([1, 2, 4]);
      expect(await links(harness)).toEqual([null, 1, 2]);
    }));

  it('links the first queued milestone behind the active one when the first queued one goes', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 3);

      await harness.actions.deleteMilestone('ada', 'shop', 2);

      expect(await links(harness)).toEqual([null, 1]);
    }));

  it('deletes the active milestone while none of its tasks has started, and starts the next one with a task past an empty one', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 3);
      await harness.actions.addTasks('ada', 'shop', [task('a', { milestone: 1 }), task('c', { milestone: 3 })]);
      await settleActive(harness.backlogs, 'shop');
      expect(await statuses(harness)).toEqual(['active', 'queued', 'queued']);

      await harness.actions.deleteMilestone('ada', 'shop', 1);

      expect(await numbers(harness)).toEqual([2, 3]);
      expect(await statuses(harness)).toEqual(['queued', 'active']);
      expect(await slugs(harness)).toEqual(['c']);
    }));

  it('keeps the queue order of the others when an empty milestone that a demoted one stands before is deleted', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 3);
      await harness.actions.addTasks('ada', 'shop', [task('c', { milestone: 3 })]);
      await settleActive(harness.backlogs, 'shop');
      await harness.actions.deleteTask('ada', 'shop', 'c');
      await settleActive(harness.backlogs, 'shop');
      expect(await links(harness)).toEqual([3, 1, null]);

      await harness.actions.deleteMilestone('ada', 'shop', 1);

      expect(await numbers(harness)).toEqual([2, 3]);
      expect(await statuses(harness)).toEqual(['queued', 'queued']);
      expect(await links(harness)).toEqual([3, null]);
    }));

  it('refuses an active milestone with a started task and an accepted one, and changes nothing', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 2);
      await harness.actions.addTasks('ada', 'shop', [task('a', { milestone: 1 })]);
      await settleActive(harness.backlogs, 'shop');
      const begun = (await tasksOf(harness))[0];
      await startRun(harness, begun.key);
      const before = await harness.queries.view('shop');
      const events = await harness.actionEvents('shop');
      await expect(harness.actions.deleteMilestone('ada', 'shop', 1)).rejects.toThrow(
        'M1 cannot be deleted: a has started',
      );

      const backlog = (await harness.backlogs.findBacklog('shop')) as { id: number };
      const [one] = await harness.backlogs.milestones(backlog.id);
      await harness.backlogs.saveMilestone({ ...one, status: 'accepted' });
      await expect(harness.actions.deleteMilestone('ada', 'shop', 1)).rejects.toThrow(
        'M1 is accepted: an accepted milestone cannot be deleted',
      );

      const after = await harness.queries.view('shop');
      expect(after.milestones.map((milestone) => milestone.number)).toEqual([1, 2]);
      expect(after.tasks).toEqual(before.tasks);
      expect(await harness.actionEvents('shop')).toEqual(events);
    }));

  it('deletes nothing and names the task when one of its tasks has started', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await harness.actions.addTasks('ada', 'shop', [task('idle', { milestone: 1 }), task('begun', { milestone: 1 })]);
      const begun = (await tasksOf(harness)).find((record) => record.slug === 'begun')!;
      await startRun(harness, begun.key);

      await expect(harness.actions.deleteMilestone('ada', 'shop', 1)).rejects.toThrow(
        'M1 cannot be deleted: begun has started',
      );

      expect(await numbers(harness)).toEqual([1]);
      expect((await slugs(harness)).sort()).toEqual(['begun', 'idle']);
      expect(await deleteEvents(harness)).toEqual([]);
    }));

  it('deletes nothing and names both tasks when a task of another milestone depends on one of them', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 2);
      await putActive(harness, 2);
      await harness.actions.addTasks('ada', 'shop', [
        task('base', { milestone: 2 }),
        task('later', { milestone: 1, depends: ['base'] }),
      ]);

      await expect(harness.actions.deleteMilestone('ada', 'shop', 2)).rejects.toThrow(
        'M2 cannot be deleted: later depends on base',
      );

      expect(await numbers(harness)).toEqual([1, 2]);
      expect((await slugs(harness)).sort()).toEqual(['base', 'later']);
    }));

  it('refuses as a task delete does when a task changed since it was read, and deletes nothing', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await harness.actions.addTasks('ada', 'shop', [task('a', { milestone: 1 }), task('b', { milestone: 1 })]);
      const [, b] = await tasksOf(harness);
      // A person's change lands between the read of the tasks and the claim: the revision of b moves.
      const original = harness.backlogs.transactionChanges.bind(harness.backlogs);
      jest.spyOn(harness.backlogs, 'transactionChanges').mockImplementation((work) =>
        original((writers) =>
          work({
            ...writers,
            tasks: async (backlogId) => {
              const read = await writers.tasks(backlogId);
              await writers.claimTasks([{ id: b.id as number, expectedRevision: 0 }]);
              return read;
            },
          }),
        ),
      );

      await expect(harness.actions.deleteMilestone('ada', 'shop', 1)).rejects.toThrow(
        /b changed since it was read: it is now revision 1/,
      );

      expect(await numbers(harness)).toEqual([1]);
      expect((await slugs(harness)).sort()).toEqual(['a', 'b']);
    }));

  it('sends as many queries for a milestone of six tasks as for one of two', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 2);
      await harness.actions.addTasks('ada', 'shop', [task('keep', { milestone: 1 })]);
      await settleActive(harness.backlogs, 'shop');
      const addAndDelete = async (number: number, slugs: string[]) => {
        await harness.actions.addTasks(
          'ada',
          'shop',
          slugs.map((slug) => task(slug, { milestone: number })),
        );
        return harness.meter.measure(() => harness.actions.deleteMilestone('ada', 'shop', number));
      };

      const small = await addAndDelete(2, ['a', 'b']);
      await harness.actions.addMilestone('ada', 'shop', { title: 'Again', goal: '' });
      const large = await addAndDelete(3, ['c', 'd', 'e', 'f', 'g', 'h']);

      // The live label of each deleted run is read by its key, one read for each task a write touches, as for any task write.
      const own = (measured: { sources: string[] }) =>
        measured.sources.filter((source) => !source.includes('"key" = $1'));
      expect(own(large).length).toBe(own(small).length);
    }));

  it('refuses a person who does not own the backlog, and writes nothing', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 1);
      await expect(harness.actions.deleteMilestone('bob', 'shop', 1)).rejects.toThrow(ForbiddenException);
      await expect(harness.actions.deleteMilestone('ada', 'shop', 9)).rejects.toThrow('no milestone M9');
      expect(await numbers(harness)).toEqual([1]);
      expect(await deleteEvents(harness)).toEqual([]);
    }));

  it('never gives the number of a deleted last milestone to a new one', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 3);
      await harness.actions.deleteMilestone('ada', 'shop', 3);
      await harness.actions.addMilestone('ada', 'shop', { title: 'Fresh', goal: '' });
      expect(await numbers(harness)).toEqual([1, 2, 4]);
      await harness.actions.deleteMilestone('ada', 'shop', 4);
      await harness.actions.deleteMilestone('ada', 'shop', 2);
      await harness.actions.addMilestone('ada', 'shop', { title: 'Again', goal: '' });
      expect(await numbers(harness)).toEqual([1, 5]);
    }));

  it('deletes a queued milestone whose task is chained to the next milestone, remakes the chain and starts the next milestone with a task', () =>
    withActions(async (harness) => {
      await withMilestones(harness, 3);
      await harness.actions.addTasks('ada', 'shop', [
        task('two', { milestone: 2, files: ['x.ts'] }),
        task('three', { milestone: 3, files: ['x.ts'] }),
      ]);
      const dependsOf = async () =>
        Object.fromEntries((await tasksOf(harness)).map((record) => [record.slug, record.depends]));
      expect(await dependsOf()).toEqual({ two: [], three: ['two'] });

      await harness.actions.deleteMilestone('ada', 'shop', 2);

      expect(await numbers(harness)).toEqual([1, 3]);
      expect(await links(harness)).toEqual([3, null]);
      expect(await dependsOf()).toEqual({ three: [] });
      await harness.actions.addMilestone('ada', 'shop', { title: 'Next', goal: '' });
      expect(await numbers(harness)).toEqual([1, 3, 4]);
    }));
});
