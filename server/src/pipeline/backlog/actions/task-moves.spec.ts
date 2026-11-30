import { BadRequestException, ConflictException } from '@nestjs/common';
import type { BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { TaskMoves } from './task-moves';

const moves = new TaskMoves(undefined as never, undefined as never, undefined as never, undefined as never);

const record = (slug: string, position: number, depends: string[] = []) =>
  ({ id: position, slug, position, depends, revision: 0 }) as unknown as BacklogTaskRecord;

describe('TaskMoves.place', () => {
  const group = [record('a', 1), record('b', 2), record('c', 3), record('d', 4)];

  it('puts the task at the index, renumbers the group from 0 and lists only the others that changed', () => {
    const { placed, moved } = moves.place(group, group[3], 1);
    expect(placed).toMatchObject({ slug: 'd', position: 1 });
    expect(moved.map(({ slug, position }) => [slug, position])).toEqual([['a', 0]]);
  });

  it('puts a task from outside the group in the group, and clamps one past the end to the end', () => {
    const { placed, moved } = moves.place(group, record('x', 9), 99);
    expect(placed).toMatchObject({ slug: 'x', position: 4 });
    expect(moved.map(({ slug, position }) => [slug, position])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
      ['d', 3],
    ]);
  });

  it('refuses a position that is not a whole number of 0 or more', () => {
    for (const position of [-1, 1.5, Number.NaN]) {
      expect(() => moves.place(group, group[0], position)).toThrow(BadRequestException);
    }
  });

  it('refuses a drop above a dependency, and a dependency dropped below its dependent', () => {
    const tasks = [record('f95', 1), record('f121', 2, ['f95'])];
    expect(() => moves.place(tasks, tasks[1], 0)).toThrow(
      new ConflictException('f121 waits for f95: it stays below it'),
    );
    expect(() => moves.place(tasks, tasks[0], 1)).toThrow(
      new ConflictException('f121 waits for f95: it stays below it'),
    );
    expect(moves.place(tasks, tasks[1], 1).placed.position).toBe(1);
  });

  it('does not refuse a task for an order it did not change', () => {
    const tasks = [record('a', 1, ['c']), record('b', 2), record('c', 3)];
    expect(() => moves.place(tasks, tasks[1], 0)).not.toThrow();
  });
});
