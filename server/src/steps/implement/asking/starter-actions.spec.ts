import type { Subtask } from '../../../contract/steps/subtask';
import type { StarterAnswerResult } from '../../../agent-result/definitions/starter/answer';
import { readContract } from '../../shared/planning/contract-items';
import { applyStarterAnswer, decisionErrors, type StarterState } from './starter-actions';

const AT = '2026-01-01T00:00:00.000Z';

function task(id: string, status: Subtask['status'], more: Partial<Subtask> = {}): Subtask {
  return {
    id,
    title: `Task ${id}`,
    description: `Does ${id}`,
    depends: [],
    files: [`${id}.ts`],
    proof: `${id}.spec.ts`,
    covers: [],
    status,
    ...more,
  };
}

const state = (more: Partial<StarterState> = {}): StarterState => ({
  contract: '- api (owner a): the api\n',
  tasks: [task('a', 'running', { covers: ['R1'] }), task('b', 'waiting', { covers: ['R2'] })],
  requirements: [
    { id: 'R1', text: 'one' },
    { id: 'R2', text: 'two' },
  ],
  keep: [],
  spent: [],
  mechanisms: [],
  asker: 'a',
  docs: new Map(),
  ...more,
});

const answer = (more: Partial<StarterAnswerResult> = {}): StarterAnswerResult => ({ decision: 'Use ids.', ...more });

const added = (id: string, covers: string[] = []) => ({
  id,
  title: `Task ${id}`,
  depends: [],
  files: [`${id}.ts`],
  proof: `${id}.spec.ts`,
  description: `Does ${id}`,
  covers,
});

describe('applyStarterAnswer', () => {
  it('writes the decision to the contract with its time and changes nothing else', () => {
    const applied = applyStarterAnswer(state(), answer(), AT);

    expect(applied.errors).toEqual([]);
    expect(readContract(applied.contract).decisions).toEqual([{ task: 'a', at: AT, text: 'Use ids.' }]);
    expect(applied.tasks).toEqual(state().tasks);
    expect(applied.changes).toEqual([]);
  });

  it('returns waitFor as the needs of the asking task and does not apply it to the tasks', () => {
    const applied = applyStarterAnswer(state(), answer({ waitFor: [{ id: 'b', what: 'the helper' }] }), AT);

    expect(applied.errors).toEqual([]);
    expect(applied.waitFor).toEqual([{ id: 'b', what: 'the helper' }]);
    expect(applied.tasks.find((item) => item.id === 'a')?.depends).toEqual([]);
  });

  it('refuses a wait that could never end', () => {
    const tasks = [task('a', 'running'), task('b', 'waiting', { depends: ['a'] })];
    const applied = applyStarterAnswer(
      state({ tasks, requirements: [] }),
      answer({ waitFor: [{ id: 'b', what: 'x' }] }),
      AT,
    );

    expect(applied.errors).toEqual(['waitFor: b: b depends on a, so waiting for it would never end']);
  });

  describe('addTask', () => {
    it('appends the task, checks it as the plan is checked, and records a plan change with its reason', () => {
      const applied = applyStarterAnswer(state(), answer({ addTask: [added('c', ['R2'])] }), AT);

      expect(applied.errors).toEqual([]);
      expect(applied.tasks.map((item) => item.id)).toEqual(['a', 'b', 'c']);
      expect(applied.changes).toEqual([
        {
          taskId: 'c',
          reason: 'Subtask a asked for it: Use ids.',
          before: [],
          after: ['Task c - files: c.ts - proof: c.spec.ts'],
        },
      ]);
    });

    it('refuses an added task that takes the id of a part that has ended, and changes nothing', () => {
      const applied = applyStarterAnswer(state({ spent: ['c'] }), answer({ addTask: [added('c', ['R2'])] }), AT);

      expect(applied.errors).toEqual(['c belongs to a part that has ended: give the new task another id']);
      expect(applied.tasks.map((item) => item.id)).toEqual(['a', 'b']);
    });

    it('refuses an added task that takes the id of a task the same answer drops, and changes nothing', () => {
      const applied = applyStarterAnswer(
        state(),
        answer({ dropTask: [{ id: 'b', reason: 'a does it' }], addTask: [added('b', ['R2'])] }),
        AT,
      );

      expect(applied.errors).toEqual(['b belongs to a part that has ended: give the new task another id']);
      expect(applied.tasks.map((item) => item.id)).toEqual(['a', 'b']);
    });

    it('gives the reason of an added task the source a caller names', () => {
      const applied = applyStarterAnswer(state(), answer({ addTask: [added('c', ['R2'])] }), AT, 'Task a merged');

      expect(applied.changes[0].reason).toBe('Task a merged: Use ids.');
    });

    it('keeps the whole decision in the reason of an added task, so the reviewers see where a cut is marked', () => {
      const applied = applyStarterAnswer(
        state(),
        answer({ decision: 'Use ids.\nThey are short.', addTask: [added('c')] }),
        AT,
      );

      expect(applied.changes[0].reason).toBe('Subtask a asked for it: Use ids.\nThey are short.');
    });

    it('refuses an invalid task: no proof, an unknown dependency, an id in use', () => {
      const bad = { ...added('b'), proof: '', depends: ['zz'] };
      const applied = applyStarterAnswer(state(), answer({ addTask: [bad] }), AT);

      expect(applied.errors).toEqual(
        expect.arrayContaining(['duplicate task id b', 'task b has no proof', 'task b depends on unknown task zz']),
      );
      expect(applied.tasks).toEqual(state().tasks);
      expect(readContract(applied.contract).decisions).toHaveLength(1);
    });

    it('refuses a task that covers an id that is no requirement', () => {
      const applied = applyStarterAnswer(state(), answer({ addTask: [added('c', ['R9'])] }), AT);

      expect(applied.errors).toEqual(['R9 is not a requirement: Task c - files: c.ts - proof: c.spec.ts']);
    });

    it('chains a task that shares a file with an earlier one and writes no chain line', () => {
      const shared = { ...added('c', ['R2']), files: ['b.ts'] };
      const applied = applyStarterAnswer(state(), answer({ addTask: [shared] }), AT);

      expect(applied.tasks.find((item) => item.id === 'c')?.depends).toEqual(['b']);
      expect(readContract(applied.contract).decisions.map((item) => item.text)).toEqual(['Use ids.']);
    });

    it('writes no decision line for a blank decision, and the reason of an added task is its source alone', () => {
      const applied = applyStarterAnswer(state(), answer({ decision: '', addTask: [added('c', ['R2'])] }), AT);

      expect(applied.errors).toEqual([]);
      expect(readContract(applied.contract).decisions).toEqual([]);
      expect(applied.changes[0].reason).toBe('Subtask a asked for it');
    });

    it('writes no decision line on a refused answer with a blank decision', () => {
      const bad = { ...added('b'), proof: '' };
      const applied = applyStarterAnswer(state(), answer({ decision: '', addTask: [bad] }), AT);

      expect(applied.errors).toEqual(expect.arrayContaining(['task b has no proof']));
      expect(readContract(applied.contract).decisions).toEqual([]);
    });

    it('chains a shared-file task, gives it the answer reason, and writes no decision line for a blank decision', () => {
      const shared = { ...added('c', ['R2']), files: ['b.ts'] };
      const applied = applyStarterAnswer(
        state(),
        answer({ decision: '', reason: 'b.ts is the file it needs', addTask: [shared] }),
        AT,
      );

      expect(applied.tasks.find((item) => item.id === 'c')?.depends).toEqual(['b']);
      expect(applied.changes[0].reason).toBe('Subtask a asked for it: b.ts is the file it needs');
      expect(readContract(applied.contract).decisions).toEqual([]);
    });

    it('adds no edge for a task that shares only a doc file with a stored task, and one for a shared code file too', () => {
      const docs = new Map([['web', ['docs/']]]);
      const tasks = [
        task('a', 'running', { covers: ['R1'], files: ['docs/x.md', 'a.ts'] }),
        task('b', 'waiting', { covers: ['R2'], files: ['b.ts'] }),
      ];
      const onlyDoc = { ...added('c', ['R2']), files: ['docs/x.md'] };
      const free = applyStarterAnswer(state({ docs, tasks }), answer({ addTask: [onlyDoc] }), AT);
      expect(free.tasks.find((item) => item.id === 'c')?.depends).toEqual([]);
      expect(readContract(free.contract).decisions.map((item) => item.text)).toEqual(['Use ids.']);

      const both = { ...added('c', ['R2']), files: ['docs/x.md', 'a.ts'] };
      const tied = applyStarterAnswer(state({ docs, tasks }), answer({ addTask: [both] }), AT);
      expect(tied.tasks.find((item) => item.id === 'c')?.depends).toEqual(['a']);
    });
  });

  describe('what an added task carries', () => {
    const listed = [{ name: 'the mechanism' }];
    const carried = { ...added('c', ['R2']), mechanisms: ['the mechanism'] };
    const entry = { id: 'rule', text: 'Every id is a number.', owner: 'c' };

    it('puts its contract entry and its keep line into the contract and the keep', () => {
      const line = { capability: 'the old flow', proof: 'old.spec.ts', tasks: ['c'] };
      const applied = applyStarterAnswer(
        state({ mechanisms: listed, keep: [{ capability: 'kept', proof: 'k.spec.ts', tasks: ['a'] }] }),
        answer({ addTask: [carried], contract: [entry], keep: [line] }),
        AT,
      );

      expect(applied.errors).toEqual([]);
      expect(readContract(applied.contract).items).toEqual([
        expect.anything(),
        expect.objectContaining({ id: 'rule', owner: 'c' }),
      ]);
      expect(applied.keep.map((item) => item.capability)).toEqual(['kept', 'the old flow']);
    });

    it('refuses a keep line that names an unknown task and a task that names a mechanism the run does not list', () => {
      const bad = { capability: 'x', proof: 'x.spec.ts', tasks: ['zz'] };
      const lines = applyStarterAnswer(state(), answer({ addTask: [carried], keep: [bad] }), AT);
      expect(lines.errors).toEqual(['keep line names unknown task zz: x']);

      const unlisted = applyStarterAnswer(
        state({ mechanisms: listed }),
        answer({ addTask: [{ ...carried, mechanisms: ['other'] }] }),
        AT,
      );
      expect(unlisted.errors).toEqual([expect.stringContaining('task c names "other"')]);
      expect(unlisted.tasks).toEqual(state().tasks);
    });

    it('accepts a task added later whose mechanism has a second place it does not join', () => {
      const withAlso = [{ name: 'the mechanism', owner: ['c.ts'], also: [{ file: 'd.ts', symbol: 'other' }] }];
      const applied = applyStarterAnswer(state({ mechanisms: withAlso }), answer({ addTask: [carried] }), AT);
      expect(applied.errors).toEqual([]);
      expect(applied.tasks.map((item) => item.id)).toEqual(['a', 'b', 'c']);
    });

    it('adds a new requirement, and refuses it while no task covers it', () => {
      const alone = applyStarterAnswer(state(), answer({ requirements: ['three'] }), AT);
      expect(alone.errors).toEqual([expect.stringContaining('R3')]);
      expect(alone.requirements).toEqual(state().requirements);

      const covered = applyStarterAnswer(
        state(),
        answer({ requirements: ['three'], addTask: [added('c', ['R3'])] }),
        AT,
      );
      expect(covered.errors).toEqual([]);
      expect(covered.requirements.map((item) => item.id)).toEqual(['R1', 'R2', 'R3']);
    });
  });

  describe('changeTask and dropTask', () => {
    it('refuses a task that has started, but a file it gains', () => {
      const refusal =
        'a has started: changeTask may only add files to it, and dropTask is only for tasks that have not started';
      const reason = 'it is wrong';
      const refused = [
        answer({ changeTask: [{ id: 'a', reason, title: 'New' }] }),
        answer({ changeTask: [{ id: 'a', reason, files: ['b.ts'] }] }),
        answer({ changeTask: [{ id: 'a', reason, files: ['a.ts'] }] }),
        answer({ changeTask: [{ id: 'a', reason, files: ['a.ts', 'c.ts'], proof: 'c.spec.ts' }] }),
        answer({ dropTask: [{ id: 'a', reason: 'not needed' }] }),
      ];

      for (const given of refused) {
        const applied = applyStarterAnswer(state(), given, AT);
        expect(applied.errors).toEqual([refusal]);
        expect(applied.tasks).toEqual(state().tasks);
        expect(applied.changes).toEqual([]);
      }
    });

    it('adds files to a started task that names a file it has with the repository in front', () => {
      const applied = applyStarterAnswer(
        state({ docs: new Map([['web', []]]) }),
        answer({
          changeTask: [{ id: 'a', reason: 'its CI fails in that test', files: ['web/a.ts', 'web/run.spec.ts'] }],
        }),
        AT,
      );

      expect(applied.errors).toEqual([]);
      expect(applied.tasks.find((item) => item.id === 'a')?.files).toEqual(['web/a.ts', 'web/run.spec.ts']);
    });

    it('adds files to a started task of several repositories that names its file in each of them', () => {
      const docs = new Map([
        ['web', []],
        ['api', []],
      ]);
      const applied = applyStarterAnswer(
        state({ docs }),
        answer({
          changeTask: [
            { id: 'a', reason: 'its CI fails in that test', files: ['web/a.ts', 'api/a.ts', 'web/run.spec.ts'] },
          ],
        }),
        AT,
      );

      expect(applied.errors).toEqual([]);
      expect(applied.tasks.find((item) => item.id === 'a')?.files).toEqual(['web/a.ts', 'api/a.ts', 'web/run.spec.ts']);
    });

    it('refuses a started task whose unnamed file it narrows to one of several repositories', () => {
      const docs = new Map([
        ['web', []],
        ['api', []],
      ]);
      const applied = applyStarterAnswer(
        state({ docs }),
        answer({
          changeTask: [{ id: 'a', reason: 'its CI fails in that test', files: ['web/a.ts', 'web/run.spec.ts'] }],
        }),
        AT,
      );

      expect(applied.errors).toEqual([
        'a has started: changeTask may only add files to it, and dropTask is only for tasks that have not started',
      ]);
      expect(applied.tasks).toEqual(state().tasks);
    });

    it('adds files to a task that has started', () => {
      const applied = applyStarterAnswer(
        state(),
        answer({
          changeTask: [{ id: 'a', reason: 'its CI fails in that test', files: ['a.ts', 'run-eta-keeper.spec.ts'] }],
        }),
        AT,
      );

      expect(applied.errors).toEqual([]);
      expect(applied.tasks.find((item) => item.id === 'a')?.files).toEqual(['a.ts', 'run-eta-keeper.spec.ts']);
      expect(applied.changes).toEqual([
        {
          taskId: 'a',
          reason: 'its CI fails in that test',
          before: ['Task a - files: a.ts - proof: a.spec.ts'],
          after: ['Task a - files: a.ts, run-eta-keeper.spec.ts - proof: a.spec.ts'],
        },
      ]);
    });

    it('refuses a task that does not exist and a drop without a reason', () => {
      const applied = applyStarterAnswer(
        state(),
        answer({ changeTask: [{ id: 'zz', reason: 'r' }], dropTask: [{ id: 'b', reason: ' ' }] }),
        AT,
      );

      expect(applied.errors).toEqual(['changeTask: no task has the id zz', 'dropTask b: say why']);
    });

    it('changes a task that has not started and records it as a plan change with its reason', () => {
      const applied = applyStarterAnswer(
        state(),
        answer({ changeTask: [{ id: 'b', reason: 'a hands its part over', files: ['b.ts', 'part.ts'] }] }),
        AT,
      );

      expect(applied.errors).toEqual([]);
      expect(applied.tasks.find((item) => item.id === 'b')?.files).toEqual(['b.ts', 'part.ts']);
      expect(applied.changes).toEqual([
        {
          taskId: 'b',
          reason: 'a hands its part over',
          before: ['Task b - files: b.ts - proof: b.spec.ts'],
          after: ['Task b - files: b.ts, part.ts - proof: b.spec.ts'],
        },
      ]);
    });

    it('drops a task that has not started with its reason when another task covers its requirement', () => {
      const tasks = [task('a', 'running', { covers: ['R1', 'R2'] }), task('b', 'waiting', { covers: ['R2'] })];
      const applied = applyStarterAnswer(
        state({ tasks }),
        answer({ dropTask: [{ id: 'b', reason: 'a does it' }] }),
        AT,
      );

      expect(applied.errors).toEqual([]);
      expect(applied.tasks.map((item) => item.id)).toEqual(['a']);
      expect(applied.changes).toEqual([
        { taskId: 'b', reason: 'a does it', before: ['Task b - files: b.ts - proof: b.spec.ts'], after: [] },
      ]);
    });

    it('refuses a drop that leaves a requirement uncovered or a task without its dependency', () => {
      const dropped = applyStarterAnswer(state(), answer({ dropTask: [{ id: 'b', reason: 'x' }] }), AT);
      expect(dropped.errors).toEqual(['R2 is not covered: two']);

      const tasks = [task('a', 'running'), task('b', 'waiting'), task('c', 'waiting', { depends: ['b'] })];
      const orphan = applyStarterAnswer(
        state({ tasks, requirements: [] }),
        answer({ dropTask: [{ id: 'b', reason: 'x' }] }),
        AT,
      );
      expect(orphan.errors).toEqual(['task c depends on unknown task b']);
    });
  });
});

describe('decisionErrors', () => {
  it('refuses actions where the answer may not act, and asks nothing about a blank decision', () => {
    expect(decisionErrors(answer({ decision: ' ' }), true)).toEqual([]);
    expect(decisionErrors(answer({ dropTask: [{ id: 'b', reason: 'x' }] }), false)).toEqual([
      'actions are not allowed here: send the decision only',
    ]);
    expect(decisionErrors(answer(), false)).toEqual([]);
  });
});
