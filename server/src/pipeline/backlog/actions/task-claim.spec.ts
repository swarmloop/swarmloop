import { ConflictException } from '@nestjs/common';
import type { BacklogTaskRecord, BacklogWriters } from '../../../history/backlog/writers';
import { claimAllOrRefuse, claimOrRefuse, holdOrRefuse } from './task-claim';
import { task, tasksOf, withActions, type Harness } from './task-actions.spec-helpers';

/** What a planner turn does with a refused action: the refusal is caught inside the transaction, which commits. */
async function committingRefusal(
  harness: Harness,
  write: (writers: BacklogWriters) => Promise<void>,
): Promise<unknown> {
  let refusal: unknown;
  await harness.backlogs.transaction(async (writers) => {
    await write(writers).catch((error: unknown) => {
      refusal = error;
    });
  });
  return refusal;
}

const ordered = (tasks: BacklogTaskRecord[]) => [...tasks].sort((left, right) => left.position - right.position);

describe('task claim', () => {
  it('refuses a claim that read a task before a move renumbered it, keeps the move and leaves the task at its revision', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b'), task('c')]);
      const [, readB] = await tasksOf(harness);
      await harness.actions.changeTask('ada', 'shop', 'a', { position: 2 });

      expect(await committingRefusal(harness, (writers) => claimOrRefuse(writers, readB, 0))).toBeInstanceOf(
        ConflictException,
      );

      expect(ordered(await tasksOf(harness)).map((record) => [record.slug, record.position, record.revision])).toEqual([
        ['b', 0, 0],
        ['c', 1, 0],
        ['a', 2, 1],
      ]);
    }));

  it('refuses a remake that read a task before another remake renumbered it, and leaves every task as it was', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b'), task('c')]);
      const [, readB] = await tasksOf(harness);
      await harness.actions.changeTask('ada', 'shop', 'a', { position: 2 });
      const before = await tasksOf(harness);

      const refusal = await committingRefusal(harness, (writers) => holdOrRefuse(writers, [readB]));

      expect((refusal as Error).message).toContain('b changed since it was read: it is now revision 0');
      expect(await tasksOf(harness)).toEqual(before);
    }));

  it('lets a change and a remake go on when the task is as it was read', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b')]);
      const [readA, readB] = await tasksOf(harness);

      await harness.backlogs.transaction((writers) => holdOrRefuse(writers, [readA]));
      await harness.backlogs.transaction((writers) => claimOrRefuse(writers, readB, 0));

      expect((await tasksOf(harness)).map((record) => record.revision)).toEqual([0, 1]);
    }));

  it("refuses a person's change that a remake overtook after its read, and the next change at that revision applies", () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b'), task('c')]);
      const readDocs = harness.docs.of;
      harness.docs.of = async (names) => {
        harness.docs.of = readDocs;
        await harness.actions.changeTask('ada', 'shop', 'a', { position: 2 });
        return readDocs(names);
      };

      await expect(
        harness.actions.changeTask('ada', 'shop', 'b', { title: 'New', expectedRevision: 0 }),
      ).rejects.toThrow('b changed since it was read: it is now revision 0');

      const [remade] = ordered(await tasksOf(harness));
      expect(remade).toMatchObject({ slug: 'b', revision: 0, title: 'Title b', position: 0 });

      await harness.actions.changeTask('ada', 'shop', 'b', { title: 'New', expectedRevision: 0 });
      expect((await tasksOf(harness)).find(({ slug }) => slug === 'b')).toMatchObject({ revision: 1, title: 'New' });
    }));

  it('reads only the tasks it checks, so a refused claim reads the same on a small and a large backlog', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b'), task('c')]);
      const [, readB] = await tasksOf(harness);
      await harness.actions.changeTask('ada', 'shop', 'a', { position: 2 });
      const refused = () =>
        harness.meter.measure(() => committingRefusal(harness, (writers) => claimOrRefuse(writers, readB, 0)));

      const small = await refused();
      await harness.actions.addTasks(
        'ada',
        'shop',
        Array.from({ length: 9 }, (_, index) => task(`extra-${index}`)),
      );
      const large = await refused();

      expect(small.result).toBeInstanceOf(ConflictException);
      expect(large.result).toBeInstanceOf(ConflictException);
      expect([large.statements, large.rows]).toEqual([small.statements, small.rows]);
      expect(new Set(small.sources).size).toBe(small.sources.length);
    }));

  it('claimAllOrRefuse moves every task to its next revision in one claim and refuses with the first task that changed since it was read, writing nothing', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b'), task('c')]);
      const [readA, readB, readC] = await tasksOf(harness);
      await harness.backlogs.claimTasks([{ id: readC.id as number, expectedRevision: 0 }]);

      await expect(
        harness.backlogs.transaction((writers) =>
          claimAllOrRefuse(writers, [
            { task: readA, expected: 0 },
            { task: readB, expected: 0 },
            { task: readC, expected: 0 },
          ]),
        ),
      ).rejects.toThrow('c changed since it was read: it is now revision 1');
      expect((await tasksOf(harness)).map((record) => record.revision)).toEqual([0, 0, 1]);

      await harness.backlogs.transaction((writers) =>
        claimAllOrRefuse(writers, [
          { task: readA, expected: 0 },
          { task: readB, expected: 0 },
        ]),
      );
      expect((await tasksOf(harness)).map((record) => record.revision)).toEqual([1, 1, 1]);
    }));
});
