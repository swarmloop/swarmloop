import type { Subtask } from '../../contract/steps/subtask';
import type { SplitFields } from '../../agent-result/definitions/plan/split-fields';
import { buildGraph } from '../plan/tasks';
import { addedTasksErrors, keepStored, plannedGraph } from './tasks';

const ONE_REPO = ['web'];
const TWO_REPOS = ['web', 'api'];

const task = (id: string, status: Subtask['status'], extra: Partial<Subtask> = {}): Subtask => ({
  id,
  title: `Task ${id}`,
  description: `Do ${id}.`,
  depends: [],
  files: [`${id}.ts`],
  proof: `${id}.spec.ts`,
  status,
  ...extra,
});

const CONTRACT = 'decisions:\n- the field is called `split`\n- subtask a: store UTC\n  in every table';

function answer(
  tasks: Subtask[],
  contract = ['decisions:\n- the field is called `split`\n- subtask a: store UTC\n  in every table'],
): SplitFields {
  return {
    contract: contract.map((text) => ({ id: '', text, owner: '' })),
    keep: [],
    tasks: tasks.map(({ status: _status, ...rest }) => rest),
  };
}

describe('addedTasksErrors', () => {
  const stored = [task('a', 'merged', { merged: { demo: 'abc' } }), task('b', 'running'), task('c', 'pending')];

  it('has none when the started tasks and the contract stay and a task is added', () => {
    expect(addedTasksErrors(stored, CONTRACT, answer([...stored, task('d', 'pending')]), ONE_REPO)).toEqual([]);
  });

  it('refuses a dropped started or merged task, in plain words', () => {
    const errors = addedTasksErrors(stored, CONTRACT, answer([stored[1], stored[2]]), ONE_REPO);
    expect(errors).toEqual(['task a already started and cannot be removed: keep it as it is']);
    expect(addedTasksErrors(stored, CONTRACT, answer([]), ONE_REPO)).toHaveLength(2);
  });

  it('refuses a started task whose title, description, files, proof or dependencies changed', () => {
    const changed = {
      ...stored[1],
      title: 'New',
      description: 'Other.',
      files: ['x.ts'],
      proof: 'x.spec.ts',
      depends: ['a'],
    };
    expect(addedTasksErrors(stored, CONTRACT, answer([stored[0], changed, stored[2]]), ONE_REPO)).toEqual([
      'task b already started and cannot be changed (title, description, files, proof, dependencies)',
    ]);
  });

  it('lets a task that did not start change or go', () => {
    expect(
      addedTasksErrors(stored, CONTRACT, answer([stored[0], stored[1], { ...stored[2], title: 'New' }]), ONE_REPO),
    ).toEqual([]);
    expect(addedTasksErrors(stored, CONTRACT, answer([stored[0], stored[1]]), ONE_REPO)).toEqual([]);
  });

  it('lets a task stored as waiting, as the split pass stores a part that has not begun, change or go', () => {
    const waiting = [task('a', 'running'), task('b', 'waiting'), task('c', 'waiting')];
    const changed = { ...waiting[1], title: 'New' };
    expect(addedTasksErrors(waiting, CONTRACT, answer([waiting[0], changed]), ONE_REPO)).toEqual([]);
    expect(addedTasksErrors(waiting, CONTRACT, answer([changed, waiting[2]]), ONE_REPO)).toEqual([
      'task a already started and cannot be removed: keep it as it is',
    ]);
  });

  it('counts an old text decision as kept when the answer carries its text in an item with an owner', () => {
    const items = { ...answer(stored), contract: [{ id: 'tz', owner: 'a', text: CONTRACT }] };
    expect(addedTasksErrors(stored, CONTRACT, items, ONE_REPO)).toEqual([]);
  });

  it('refuses a contract decision that is gone, and accepts the same decisions in other entries', () => {
    const errors = addedTasksErrors(
      stored,
      CONTRACT,
      answer(stored, ['decisions:\n- the field is called `split`']),
      ONE_REPO,
    );
    expect(errors).toEqual([
      'the contract decision "subtask a: store UTC in every table" is already followed and cannot be removed',
    ]);
    expect(
      addedTasksErrors(
        stored,
        CONTRACT,
        answer(stored, ['the field is called `split`', 'subtask a: store UTC\nin every table']),
        ONE_REPO,
      ),
    ).toEqual([]);
  });

  it('checks nothing for a first plan, with no stored task or only planned ones', () => {
    expect(addedTasksErrors([], '', answer([task('x', 'pending')]), ONE_REPO)).toEqual([]);
    expect(addedTasksErrors([task('c', 'pending')], CONTRACT, answer([]), ONE_REPO)).toEqual([]);
  });

  it('accepts a started task whose file the answer names with its repository, when the run has one repository', () => {
    const running = [task('b', 'running', { files: ['a.ts'] })];
    const named = [{ ...running[0], files: ['web/a.ts'] }];
    expect(addedTasksErrors(running, CONTRACT, answer(named), ONE_REPO)).toEqual([]);
  });

  it('accepts a started task whose unnamed file the answer names in each repository of the run', () => {
    const running = [task('b', 'running', { files: ['a.ts'] })];
    const named = [{ ...running[0], files: ['web/a.ts', 'api/a.ts'] }];
    expect(addedTasksErrors(running, CONTRACT, answer(named), TWO_REPOS)).toEqual([]);
  });

  it('accepts a started task whose stored file the answer names with its repository, when the run has several', () => {
    const running = [task('b', 'running', { files: ['a.ts'] })];
    const narrowed = [{ ...running[0], files: ['web/a.ts'] }];
    expect(addedTasksErrors(running, CONTRACT, answer(narrowed), TWO_REPOS)).toEqual([]);
  });

  it('refuses a file added to a started task of several repositories, with the file it has in each', () => {
    const running = [task('b', 'running', { files: ['a.ts'] })];
    const added = [{ ...running[0], files: ['web/a.ts', 'api/a.ts', 'web/c.ts'] }];
    expect(addedTasksErrors(running, CONTRACT, answer(added), TWO_REPOS)).toEqual([
      'task b already started and cannot be changed (files)',
    ]);
  });

  it('refuses a stored file of a started task of several repositories that the answer drops', () => {
    const running = [task('b', 'running', { files: ['a.ts', 'web/b.ts'] })];
    const dropped = [{ ...running[0], files: ['a.ts'] }];
    expect(addedTasksErrors(running, CONTRACT, answer(dropped), TWO_REPOS)).toEqual([
      'task b already started and cannot be changed (files)',
    ]);
  });
});

describe('plannedGraph', () => {
  const docs = new Map([
    ['web', []],
    ['api', []],
  ]);

  it('chains a new task to a started task whose stored file it names in another repository of the run', () => {
    const stored = [task('a', 'running', { files: ['a.ts'] })];
    const planned = answer([{ ...stored[0], files: ['web/a.ts'] }, task('n', 'pending', { files: ['api/a.ts'] })]);

    const graph = plannedGraph(stored, planned, docs);

    expect(graph.tasks.find((item) => item.id === 'n')?.depends).toEqual(['a']);
    expect(graph.tasks.find((item) => item.id === 'a')).toEqual(stored[0]);
  });

  it('makes a new task wait for a started task even when the answer lists the new task first', () => {
    const stored = [task('a', 'running', { files: ['a.ts'] })];
    const planned = answer([task('n', 'pending', { files: ['api/a.ts'] }), { ...stored[0], files: ['web/a.ts'] }]);

    const graph = plannedGraph(stored, planned, docs);

    expect(graph.tasks.find((item) => item.id === 'n')?.depends).toEqual(['a']);
    expect(graph.tasks.find((item) => item.id === 'a')).toEqual(stored[0]);
  });
});

describe('keepStored', () => {
  it('keeps the started task with its status and merge commits, and leaves new and planned tasks as built', () => {
    const stored = [task('a', 'merged', { merged: { demo: 'abc' }, note: 'delivered' }), task('c', 'pending')];
    const graph = buildGraph(
      answer([task('a', 'pending'), task('c', 'pending', { title: 'New' }), task('d', 'pending')]),
      new Map(),
    );

    const kept = keepStored(stored, graph);

    expect(kept.tasks[0]).toEqual(stored[0]);
    expect(kept.tasks.slice(1).map((item) => [item.id, item.title, item.status])).toEqual([
      ['c', 'New', 'pending'],
      ['d', 'Task d', 'pending'],
    ]);
    expect(kept.contract).toBe(graph.contract);
  });

  it('takes the planned version of a waiting task and the stored version of a running one', () => {
    const stored = [task('a', 'running', { note: 'busy' }), task('b', 'waiting')];
    const graph = buildGraph(
      answer([task('a', 'pending', { title: 'Other' }), task('b', 'pending', { title: 'New' })]),
      new Map(),
    );

    const kept = keepStored(stored, graph);

    expect(kept.tasks[0]).toEqual(stored[0]);
    expect(kept.tasks[1]).toMatchObject({ id: 'b', title: 'New', status: 'pending' });
  });
});
