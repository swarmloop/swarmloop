import { keepAfter, type KeepLine } from './keep-lines';

const line = (capability: string, tasks: string[]): KeepLine => ({ capability, proof: `${capability}.spec.ts`, tasks });
const task = (id: string, covers: string[] = []) => ({ id, covers });

describe('keepAfter', () => {
  const before = [task('a', ['R1']), task('b', ['R2']), task('c', ['R2'])];

  it('returns the lines as given when every task they name stays', () => {
    const lines = [line('login', ['a', 'b'])];
    const { keep, gone } = keepAfter(lines, before, before);
    expect(keep[0]).toBe(lines[0]);
    expect(gone).toEqual([]);
  });

  it('takes a dropped task off a line that names another task too, keeping the order', () => {
    const { keep, gone } = keepAfter([line('login', ['b', 'a', 'c'])], before, [task('a', ['R1']), task('c', ['R2'])]);
    expect(keep).toEqual([line('login', ['a', 'c'])]);
    expect(gone).toEqual([]);
  });

  it('moves a line left with no task to the tasks that cover the requirements of the dropped ones', () => {
    const { keep, gone } = keepAfter([line('export', ['b'])], before, [task('a', ['R1']), task('c', ['R2'])]);
    expect(keep).toEqual([line('export', ['c'])]);
    expect(gone).toEqual([]);
  });

  it('returns a line that no task can carry in gone, with the ids it had', () => {
    const { keep, gone } = keepAfter([line('legacy', ['a']), line('export', ['b'])], before, [task('c', ['R2'])]);
    expect(keep).toEqual([line('export', ['c'])]);
    expect(gone).toEqual([line('legacy', ['a'])]);
  });

  it('lets a line that names a task unknown before the change go when nothing covers it', () => {
    const { keep, gone } = keepAfter([line('old', ['lost'])], before, before);
    expect(keep).toEqual([]);
    expect(gone).toEqual([line('old', ['lost'])]);
  });
});
