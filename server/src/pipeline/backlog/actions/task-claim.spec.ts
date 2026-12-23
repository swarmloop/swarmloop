import { ConflictException } from '@nestjs/common';
import { claimOrRefuse, holdOrRefuse } from './task-claim';
import { task, tasksOf, withActions } from './task-actions.spec-helpers';

describe('task claim', () => {
  it("refuses a person's change that read a task before a move renumbered it, and keeps the move", () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b'), task('c')]);
      const [, readB] = await tasksOf(harness);
      await harness.actions.changeTask('ada', 'shop', 'a', { position: 2 });

      await expect(harness.backlogs.transaction((writers) => claimOrRefuse(writers, readB, 0))).rejects.toThrow(
        ConflictException,
      );

      const ordered = (await tasksOf(harness)).sort((left, right) => left.position - right.position);
      expect(ordered.map((record) => [record.slug, record.position, record.revision])).toEqual([
        ['b', 0, 0],
        ['c', 1, 0],
        ['a', 2, 1],
      ]);
    }));

  it('refuses a remake that read a task before another remake renumbered it, and writes nothing', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b'), task('c')]);
      const [, readB] = await tasksOf(harness);
      await harness.actions.changeTask('ada', 'shop', 'a', { position: 2 });

      await expect(harness.backlogs.transaction((writers) => holdOrRefuse(writers, [readB]))).rejects.toThrow(
        'b changed since it was read: it is now revision 0',
      );
    }));

  it('lets a change and a remake go on when the task is as it was read', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b')]);
      const [readA, readB] = await tasksOf(harness);

      await harness.backlogs.transaction((writers) => holdOrRefuse(writers, [readA]));
      await harness.backlogs.transaction((writers) => claimOrRefuse(writers, readB, 0));

      expect((await tasksOf(harness)).map((record) => record.revision)).toEqual([0, 1]);
    }));
});
