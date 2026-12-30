import type { PlanReplyResult } from '../../../agent-result/definitions/plan/reply';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ModelStepContext } from '../../model-step-context';
import { messageCheck, messageOutputs, onceReads, readMessageState } from './changes';

const AT = '2026-11-17T09:00:00.000Z';

const task = (id: string, status: string, depends: string[] = []) => ({
  id,
  title: `Task ${id}`,
  description: `Do ${id}.`,
  depends,
  files: [`${id}.ts`],
  proof: `${id}.spec.ts`,
  covers: ['R1'],
  status,
});

/** A context that rereads the given documents by kind. */
function context(stored: Record<string, unknown>): ModelStepContext {
  return {
    opened: { run: { key: 'PROJ-1' } },
    reread: async (artifact: { kind: string }) => stored[artifact.kind] ?? null,
  } as unknown as ModelStepContext;
}

async function read(
  extra: Record<string, unknown> = {},
  lines: { taskId: string; status: string }[] = [],
  readOnly: string[] = [],
) {
  const stored = {
    [ARTIFACTS.subtasks.kind]: [task('a', 'running'), task('b', 'pending', ['a'])],
    [ARTIFACTS.contract.kind]: '- store UTC',
    [ARTIFACTS.requirementList.kind]: [{ id: 'R1', text: 'ship it' }],
    ...extra,
  };
  const ctx = context(stored);
  const graph = { tasks: stored[ARTIFACTS.subtasks.kind] as never[], contract: '- store UTC', keep: [] };
  return readMessageState(ctx, 'PROJ-1', graph, new Map(), lines, AT, readOnly);
}

const reply = (value: Partial<PlanReplyResult>): PlanReplyResult => ({ reply: 'Done.', ...value });
const SOURCE = 'The planner answered ana';
const event = { key: 'message-1', source: SOURCE, at: AT };

describe('a message to an epic with started parts', () => {
  it('accepts a change that takes a dependency off a part that has not started, and stores it once', async () => {
    const state = await read();
    const answer = reply({
      decision: 'b needs no a',
      changeTask: [{ id: 'b', depends: [], reason: 'no shared file' }],
    });

    expect(messageCheck(state, AT, SOURCE)(answer)).toEqual([]);
    const [output] = messageOutputs(state, answer, event);
    expect(output.artifact).toBe(ARTIFACTS.plannerChanges);
    expect(output.value).toMatchObject([{ key: 'message-1', source: 'The planner answered ana' }]);
  });

  it("refuses a message's added task under the id of a part that has ended, and says so to the planner", async () => {
    const state = await read({}, [{ taskId: 'z', status: 'done' }]);
    const answer = reply({
      decision: 'z joins the epic.',
      addTask: [
        {
          id: 'z',
          title: 'Task z',
          description: 'Do z.',
          depends: [],
          files: ['z.ts'],
          proof: 'z.spec.ts',
          covers: ['R1'],
        },
      ],
    });

    expect(messageCheck(state, AT, SOURCE)(answer)).toEqual([
      'z belongs to a part that has ended: give the new task another id',
    ]);
  });

  it('refuses a changed task that names a file of a read-only repository, with the reason', async () => {
    const state = await read({}, [], ['demo']);
    const answer = reply({
      decision: 'b moves to the demo file.',
      changeTask: [{ id: 'b', files: ['demo/b.ts'], reason: 'r' }],
    });

    expect(messageCheck(state, AT, SOURCE)(answer)).toEqual([
      'demo/b.ts: the repository demo is read only and the file cannot be changed',
    ]);
  });

  it('stores nothing and checks nothing for a reply with no actions', async () => {
    const state = await read();

    expect(messageCheck(state, AT, SOURCE)(reply({}))).toEqual([]);
    expect(messageOutputs(state, reply({}), event)).toEqual([]);
  });

  it('stores a decision given alone, so that the pass writes it to the contract', async () => {
    const state = await read();
    const answer = reply({ decision: 'Dates are stored in UTC.' });

    expect(messageCheck(state, AT, SOURCE)(answer)).toEqual([]);
    const [output] = messageOutputs(state, answer, event);
    expect(output.value).toMatchObject([{ key: 'message-1', answer: { decision: 'Dates are stored in UTC.' } }]);
  });

  it('asks again with the words of the apply when a started part is changed', async () => {
    const state = await read();
    const answer = reply({ decision: 'x', changeTask: [{ id: 'a', title: 'New', reason: 'r' }] });

    expect(messageCheck(state, AT, SOURCE)(answer)).toEqual([
      'a has started: changeTask may only add files to it, and dropTask is only for tasks that have not started',
    ]);
  });

  it('keeps the reply text as the reason, not the decision, when the reply acts without one', async () => {
    const state = await read();
    const answer = reply({ dropTask: [{ id: 'b', reason: 'r' }] });

    expect(messageCheck(state, AT, SOURCE)(answer)).toEqual([]);
    const [output] = messageOutputs(state, answer, event);
    expect(output.value).toMatchObject([{ answer: { decision: '', reason: 'Done.' } }]);
  });

  it('checks a second message against the tasks the stored change leaves', async () => {
    const first = await read();
    const drop = reply({ decision: 'drop b', dropTask: [{ id: 'b', reason: 'not needed' }] });
    const [stored] = messageOutputs(first, drop, event);

    const second = await read({ [ARTIFACTS.plannerChanges.kind]: stored.value });

    expect(second.pending).toHaveLength(1);
    expect(
      messageCheck(second, AT, SOURCE)(reply({ decision: 'x', changeTask: [{ id: 'b', depends: [], reason: 'r' }] })),
    ).toEqual(['changeTask: no task has the id b']);
  });

  it('does not check against a change a pass already took', async () => {
    const first = await read();
    const drop = reply({ decision: 'drop b', dropTask: [{ id: 'b', reason: 'not needed' }] });
    const [stored] = messageOutputs(first, drop, event);

    const second = await read({
      [ARTIFACTS.plannerChanges.kind]: stored.value,
      [ARTIFACTS.starterTaken.kind]: '["message-1"]',
    });

    expect(
      messageCheck(second, AT, SOURCE)(reply({ decision: 'x', changeTask: [{ id: 'b', depends: [], reason: 'r' }] })),
    ).toEqual([]);
  });
});

describe('onceReads', () => {
  it('reads a document of one kind once, however many callers ask for it', async () => {
    const asked: string[] = [];
    const reads = onceReads({
      reread: (async (artifact: { kind: string }) => {
        asked.push(artifact.kind);
        return artifact.kind;
      }) as ModelStepContext['reread'],
    });

    expect(await reads.reread(ARTIFACTS.keep)).toBe('keep');
    expect(await reads.reread(ARTIFACTS.keep)).toBe('keep');
    await reads.reread(ARTIFACTS.contract);

    expect(asked).toEqual(['keep', 'contract']);
  });
});
