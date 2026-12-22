import { BadRequestException, ConflictException } from '@nestjs/common';
import type { BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { TaskMoves } from './task-moves';

const moves = new TaskMoves(
  undefined as never,
  undefined as never,
  undefined as never,
  undefined as never,
  undefined as never,
);

const record = (slug: string, position: number, depends: string[] = [], extra: Partial<BacklogTaskRecord> = {}) =>
  ({ id: position, slug, position, depends, revision: 0, runKey: null, ...extra }) as unknown as BacklogTaskRecord;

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

  it('puts a task above a task it waits for only through a chain edge, and below a task that waits for it so', () => {
    const tasks = [record('f95', 1), record('f121', 2, ['f95'], { chained: ['f95'] })];
    const above = moves.place(tasks, tasks[1], 0);
    expect(above.placed.position).toBe(0);
    expect(moves.place(tasks, tasks[0], 1).placed.position).toBe(1);
    const written = [record('f95', 1), record('f121', 2, ['f95', 'f12'], { chained: ['f95'] }), record('f12', 3)];
    expect(() => moves.place(written, written[1], 0)).toThrow(ConflictException);
  });

  it('puts a task above a started dependency, written or chained, and below a started task that waits for it', () => {
    const started = { runKey: 'f95-1' };
    const tasks = [record('f95', 1, [], started), record('f121', 2, ['f95'])];
    expect(moves.place(tasks, tasks[1], 0).placed.position).toBe(0);
    const waiting = [record('f95', 1), record('f121', 2, ['f95'], started)];
    expect(moves.place(waiting, waiting[0], 1).placed.position).toBe(1);
  });

  it('does not refuse a task for an order it did not change', () => {
    const tasks = [record('a', 1, ['c']), record('b', 2), record('c', 3)];
    expect(() => moves.place(tasks, tasks[1], 0)).not.toThrow();
  });
});

describe('TaskMoves.fixesFirst', () => {
  const none = { fixesMain: null, fixesFlaky: null };
  const planned = () => [record('a', 1, [], none), record('b', 2, [], none)];

  it('puts a task that fixes a flaky check before every planned task', () => {
    const existing = planned();
    const added = [record('fix', 3, [], { ...none, fixesFlaky: 'api: flaky test' })];
    moves.fixesFirst(added, existing);
    expect(added[0].position).toBeLessThan(Math.min(...existing.map(({ position }) => position)));
  });

  it('still puts a task that fixes a red main before every planned task', () => {
    const existing = planned();
    const added = [record('fix', 3, [], { ...none, fixesMain: 'main is red' })];
    moves.fixesFirst(added, existing);
    expect(added[0].position).toBeLessThan(Math.min(...existing.map(({ position }) => position)));
  });

  it('leaves a task with neither mark where it is, and the planned tasks where they are', () => {
    const existing = planned();
    const added = [record('new', 3, [], none)];
    moves.fixesFirst(added, existing);
    expect(added[0].position).toBe(3);
    expect(existing.map(({ position }) => position)).toEqual([1, 2]);
  });
});
