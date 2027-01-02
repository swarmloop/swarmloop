import { ConflictException } from '@nestjs/common';
import { settleActive } from './actions.spec-helpers';
import { task, tasksOf, withActions, type Harness } from './task-actions.spec-helpers';

/** M1 is active with a1, M2 and M3 are queued behind it with b2 and c3, and `item` is a backlog item that needs c3. */
async function withQueue(body: (harness: Harness) => Promise<void>) {
  await withActions(async (harness) => {
    for (const title of ['One', 'Two', 'Three']) await harness.actions.addMilestone('ada', 'shop', { title, goal: '' });
    await harness.actions.addTasks('ada', 'shop', [
      task('a1', { milestone: 1 }),
      task('b2', { milestone: 2 }),
      task('c3', { milestone: 3 }),
      task('w3', { milestone: 3, depends: ['c3'] }),
      task('item', { depends: ['c3'] }),
    ]);
    await settleActive(harness.backlogs, 'shop');
    await body(harness);
  });
}

const refusal = "M2 cannot come before M3 in the queue: it needs M3's unfinished tasks";

/** What a refused write must leave as it is: the tasks and the recorded actions. */
async function stored(harness: Harness) {
  return { tasks: await tasksOf(harness), events: await harness.actionEvents('shop') };
}

async function refused(harness: Harness, write: () => Promise<unknown>, words = refusal) {
  const before = await stored(harness);
  await expect(write()).rejects.toThrow(ConflictException);
  await expect(write()).rejects.toThrow(words);
  expect(await stored(harness)).toEqual(before);
}

describe('task writes and the order of the queue', () => {
  it('refuses an added task that makes a queued milestone need one queued behind it', () =>
    withQueue((harness) =>
      refused(harness, () => harness.actions.addTasks('ada', 'shop', [task('n2', { milestone: 2, depends: ['c3'] })])),
    ));

  it('refuses a change of depends that makes a queued milestone need one queued behind it', () =>
    withQueue((harness) =>
      refused(harness, () => harness.actions.changeTask('ada', 'shop', 'b2', { depends: ['c3'] })),
    ));

  it('refuses a drag of a task to a milestone that would then need one queued behind it', () =>
    withQueue((harness) =>
      refused(harness, () => harness.actions.changeTask('ada', 'shop', 'w3', { milestone: 2, position: 0 })),
    ));

  it('refuses a move of a backlog item into a milestone that would then need one queued behind it', () =>
    withQueue((harness) => refused(harness, () => harness.actions.moveItem('ada', 'shop', 'item', { milestone: 2 }))));

  it('names the active milestone when it would need a queued one', () =>
    withQueue((harness) =>
      refused(
        harness,
        () => harness.actions.changeTask('ada', 'shop', 'a1', { depends: ['b2'] }),
        'M1 cannot come before M2 in the queue',
      ),
    ));

  it('allows a need on an earlier milestone and a new task that shares a file with a later one', () =>
    withQueue(async (harness) => {
      await harness.actions.changeTask('ada', 'shop', 'c3', { depends: ['b2'] });
      await harness.actions.addTasks('ada', 'shop', [task('late', { milestone: 1, files: ['c3.ts'] })]);
      const c3 = (await tasksOf(harness)).find((record) => record.slug === 'c3')!;
      expect(c3.depends).toEqual(['b2', 'late']);
    }));

  it('leaves a break that is already stored, and lets an unrelated write pass', () =>
    withQueue(async (harness) => {
      const b2 = (await tasksOf(harness)).find((record) => record.slug === 'b2')!;
      await harness.backlogs.saveTask({ ...b2, depends: ['c3'] });

      await harness.actions.changeTask('ada', 'shop', 'a1', { title: 'Renamed' });
      await harness.actions.addTasks('ada', 'shop', [task('n1', { milestone: 1 })]);
      expect((await tasksOf(harness)).find((record) => record.slug === 'b2')!.depends).toEqual(['c3']);
    }));

  it('leaves the others of the queue in their order when a queued milestone is deleted afterwards', () =>
    withQueue(async (harness) => {
      await refused(harness, () => harness.actions.changeTask('ada', 'shop', 'b2', { depends: ['c3'] }));
      await harness.actions.deleteMilestone('ada', 'shop', 2);

      const view = await harness.queries.view('shop');
      expect(view.milestones.map((milestone) => [milestone.number, milestone.queuedAfter])).toEqual([
        [1, null],
        [3, 1],
      ]);
    }));
});
