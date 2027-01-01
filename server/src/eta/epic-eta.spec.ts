import { HELD_BY_PLANNER, TAKES_LONGER, WAITS_FOR_YOU } from '../contract/views/eta';
import { etaAfter } from './run-eta';
import type { SubtaskStatus } from '../contract/states/run-state';
import type { EtaTable, TaskInput } from './eta.types';
import { emptyTable, MIN, NOW } from './eta.spec-helpers';
import { epicEta } from './epic-eta';

const table = (): EtaTable => ({
  ...emptyTable(),
  epic: { steps: { 'implement-improve': [7 * MIN] }, visits: {} },
  unstarted: { part: 10 * MIN, task: null },
});
const OWN = etaAfter(5 * MIN, NOW);
const task = (id: string, depends: string[] = [], status: SubtaskStatus = 'waiting'): TaskInput => ({
  id,
  status,
  depends,
});
const leftOf = (tasks: TaskInput[], parallel = 3, t = table()) =>
  epicEta('implement', OWN, tasks, t, parallel, NOW, 'part')?.leftMs;

describe('epicEta', () => {
  it('gives the longest chain of a graph of 6 tasks', () => {
    const tasks = [task('a'), task('b', ['a']), task('c', ['b']), task('d'), task('e', ['d']), task('f', ['a', 'e'])];
    expect(leftOf(tasks, 6)).toBe(3 * 10 * MIN + 7 * MIN);
  });

  it('gives about four task lengths for 12 independent tasks with parallel 3', () => {
    const tasks = Array.from({ length: 12 }, (_, i) => task(`t${i}`));
    expect(leftOf(tasks, 3)).toBe(4 * 10 * MIN + 7 * MIN);
  });

  it('changes when a task merges', () => {
    const before = leftOf([task('a'), task('b', ['a'])]);
    const after = leftOf([task('a', [], 'merged'), task('b', ['a'])]);
    expect(before! - after!).toBe(10 * MIN);
  });

  it('counts a green task as nothing and a started task by its own stored estimate', () => {
    const started: TaskInput = { ...task('a', [], 'running'), eta: etaAfter(25 * MIN, NOW) };
    expect(leftOf([started, task('g', [], 'green')])).toBe(25 * MIN + 7 * MIN);
  });

  it('measures a task with no estimate by the median of its own kind of work', () => {
    const numbers = { ...table(), unstarted: { part: 10 * MIN, task: 40 * MIN } };
    expect(epicEta('implement', OWN, [task('a')], numbers, 3, NOW, 'task')?.leftMs).toBe(40 * MIN + 7 * MIN);
    expect(epicEta('implement', OWN, [task('a')], numbers, 3, NOW, 'part')?.leftMs).toBe(10 * MIN + 7 * MIN);
  });

  it('counts a stored estimate down to now', () => {
    const started: TaskInput = { ...task('a', [], 'running'), eta: etaAfter(25 * MIN, NOW) };
    const later = new Date(Date.parse(NOW) + 10 * MIN).toISOString();
    expect(epicEta('implement', OWN, [started], table(), 3, later, 'part')?.leftMs).toBe(15 * MIN + 7 * MIN);
  });

  it('waits for you when a task is blocked or its run waits for a person', () => {
    expect(epicEta('implement', OWN, [task('a'), task('b', [], 'blocked')], table(), 3, NOW, 'part')).toEqual(
      WAITS_FOR_YOU,
    );
    const stuck: TaskInput = { ...task('a', [], 'running'), eta: WAITS_FOR_YOU };
    expect(epicEta('implement', OWN, [stuck], table(), 3, NOW, 'part')).toEqual(WAITS_FOR_YOU);
  });

  it('reads held with its planner when a task waits for its planner, and waits for you when a person is waited for too', () => {
    const held: TaskInput = { ...task('a', [], 'running'), eta: HELD_BY_PLANNER };
    expect(epicEta('implement', OWN, [held], table(), 3, NOW, 'part')).toEqual(HELD_BY_PLANNER);
    const stuck: TaskInput = { ...task('b', [], 'running'), eta: WAITS_FOR_YOU };
    expect(epicEta('implement', OWN, [held, stuck], table(), 3, NOW, 'part')).toEqual(WAITS_FOR_YOU);
    expect(epicEta('implement', OWN, [held, task('c', [], 'blocked')], table(), 3, NOW, 'part')).toEqual(WAITS_FOR_YOU);
  });

  it('lets a person wait win over a task that takes longer than usual', () => {
    const slow: TaskInput = { ...task('a', [], 'running'), eta: TAKES_LONGER };
    const stuck: TaskInput = { ...task('b', [], 'running'), eta: WAITS_FOR_YOU };
    expect(epicEta('implement', OWN, [slow, stuck], table(), 3, NOW, 'part')).toEqual(WAITS_FOR_YOU);
  });

  it('says it takes longer than usual when the longest chain holds a task that does', () => {
    const slow: TaskInput = { ...task('a', [], 'running'), eta: TAKES_LONGER };
    expect(epicEta('implement', OWN, [slow, task('b', ['a'])], table(), 3, NOW, 'part')).toEqual(TAKES_LONGER);
  });

  it('gives a time when a task that takes longer than usual is off the longest chain', () => {
    const slow: TaskInput = { ...task('a', [], 'running'), eta: TAKES_LONGER };
    const tasks = [slow, task('b'), task('c', ['b'])];
    expect(leftOf(tasks, 3)).toBe(2 * 10 * MIN + 7 * MIN);
  });

  it('reads the parent alone when no task is left, whatever its own estimate says', () => {
    expect(leftOf([task('a', [], 'merged'), task('b', [], 'skipped')])).toBe(5 * MIN);
    expect(epicEta('implement', WAITS_FOR_YOU, [task('a', [], 'merged')], table(), 3, NOW, 'part')).toEqual(
      WAITS_FOR_YOU,
    );
    expect(epicEta('implement', TAKES_LONGER, [task('a', [], 'skipped')], table(), 3, NOW, 'part')).toEqual(
      TAKES_LONGER,
    );
  });

  it('does not read the parent own estimate while a task remains', () => {
    const tasks = [task('a'), task('b', ['a'])];
    expect(epicEta('implement', WAITS_FOR_YOU, tasks, table(), 3, NOW, 'part')).toEqual(
      epicEta('implement', OWN, tasks, table(), 3, NOW, 'part'),
    );
    expect(epicEta('implement', TAKES_LONGER, tasks, table(), 3, NOW, 'part')).toEqual(
      epicEta('implement', OWN, tasks, table(), 3, NOW, 'part'),
    );
    expect(leftOf(tasks)).toBe(2 * 10 * MIN + 7 * MIN);
  });

  it('adds the median of the next step and nothing after the last step, and survives a cycle and unknown ids', () => {
    const tasks = [task('a', ['b', 'zzz']), task('b', ['a'])];
    expect(epicEta('done', OWN, tasks, table(), 3, NOW, 'part')?.leftMs).toBe(20 * MIN);
    expect(epicEta('implement', OWN, [task('a')], table(), 3, NOW, 'part')?.leftMs).toBe(10 * MIN + 7 * MIN);
  });
});
