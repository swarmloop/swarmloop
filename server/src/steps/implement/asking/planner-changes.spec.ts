import type { Subtask } from '../../../contract/steps/subtask';
import { replyAnswer, untaken, withPending, withPendingChange, type PlannerChange } from './planner-changes';
import type { StarterState } from './starter-actions';

const AT = '2026-01-01T00:00:00.000Z';

const task = (id: string, covers: string[] = []): Subtask => ({
  id,
  title: `Task ${id}`,
  description: `Does ${id}`,
  depends: [],
  files: [`${id}.ts`],
  proof: `${id}.spec.ts`,
  covers,
  status: 'waiting',
});

const added = (id: string, depends: string[] = []) => ({
  id,
  title: `Task ${id}`,
  depends,
  files: [`${id}.ts`],
  proof: `${id}.spec.ts`,
  description: `Does ${id}`,
  covers: ['R1'],
});

const change = (key: string, answer: PlannerChange['answer']): PlannerChange => ({
  key,
  at: AT,
  source: `A person asked (${key})`,
  answer,
});

const state: StarterState = {
  contract: '- api (owner a): the api\n',
  tasks: [task('a', ['R1'])],
  requirements: [{ id: 'R1', text: 'one' }],
  keep: [],
  mechanisms: [],
  spent: [],
  asker: 'epic planner',
  docs: new Map(),
};

describe('planner changes', () => {
  it('appends a change, and drops the taken ones and an earlier copy of its event', () => {
    const first = change('m1', { decision: 'one' });
    const second = change('m2', { decision: 'two' });
    const again = change('m2', { decision: 'two, again' });

    expect(withPendingChange([], [], first)).toEqual([first]);
    expect(withPendingChange([first, second], ['m1'], again)).toEqual([again]);
  });

  it('lists the changes whose key is not taken, in order', () => {
    const changes = [change('m1', { decision: 'one' }), change('m2', { decision: 'two' })];

    expect(untaken(changes, ['m1']).map((item) => item.key)).toEqual(['m2']);
    expect(untaken(changes, [])).toEqual(changes);
  });

  it('applies the untaken changes in order, so that each is checked against what the earlier ones left', () => {
    const changes = [
      change('m1', { decision: 'add b', addTask: [added('b')] }),
      change('m2', { decision: 'add c after b', addTask: [added('c', ['b'])] }),
      change('m3', { decision: 'drop b', dropTask: [{ id: 'b', reason: 'not needed' }] }),
    ];

    const folded = withPending(state, changes, [], AT);

    expect(folded.taken.map((item) => item.applied.errors.length > 0)).toEqual([false, false, true]);
    expect(folded.state.tasks.map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps the id a stored change dropped spent for the changes after it', () => {
    const changes = [
      change('m1', { decision: 'drop b', dropTask: [{ id: 'b', reason: 'not needed' }] }),
      change('m2', { decision: 'add b again', addTask: [added('b')] }),
    ];

    const folded = withPending({ ...state, tasks: [task('a', ['R1']), task('b')] }, changes, [], AT);

    expect(folded.taken.map((item) => item.applied.errors)).toEqual([
      [],
      ['b belongs to a part that has ended: give the new task another id'],
    ]);
    expect(folded.state.tasks.map((item) => item.id)).toEqual(['a']);
  });

  it('skips the taken changes and leaves the decision of a refused one', () => {
    const changes = [
      change('m1', { decision: 'add b', addTask: [added('b')] }),
      change('m2', { decision: 'drop a', dropTask: [{ id: 'zz', reason: 'gone' }] }),
    ];

    const folded = withPending(state, changes, ['m1'], AT);

    expect(folded.taken.map((item) => item.change.key)).toEqual(['m2']);
    expect(folded.taken[0].applied.errors).toEqual(['dropTask: no task has the id zz']);
    expect(folded.state.tasks).toEqual(state.tasks);
    expect(folded.state.contract).toContain('drop a');
  });
});

describe('replyAnswer', () => {
  it('gives no answer to a reply that decides and changes nothing', () => {
    expect(replyAnswer({ reply: 'Fine.' })).toBeNull();
    expect(replyAnswer({ reply: 'Fine.', decision: '  ' })).toBeNull();
  });

  it('gives a decision alone as an answer', () => {
    expect(replyAnswer({ reply: 'Done.', decision: ' Dates are UTC. ' })).toMatchObject({ decision: 'Dates are UTC.' });
  });

  it('keeps the reply text as the reason of actions given without a decision, never as the decision', () => {
    const answer = replyAnswer({ reply: ' Done. ', dropTask: [{ id: 'b', reason: 'Needless' }] });

    expect(answer).toMatchObject({ decision: '', reason: 'Done.', dropTask: [{ id: 'b' }] });
  });

  it('writes no contract line for a reply that adds a task with no decision, and the task keeps the reply as its reason', () => {
    const answer = replyAnswer({ reply: 'Done.', addTask: [added('b')] })!;

    const folded = withPending(state, [change('m1', answer)], [], AT);

    expect(folded.taken[0].applied.errors).toEqual([]);
    expect(folded.state.contract).toBe(state.contract);
    expect(folded.taken[0].applied.changes).toEqual([
      expect.objectContaining({ taskId: 'b', reason: 'A person asked (m1): Done.' }),
    ]);
  });
});
