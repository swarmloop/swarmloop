import type { RunEntity } from '../../../history/entities';
import type { Subtask } from '../../../contract/steps/subtask';
import type { StarterAnswerResult } from '../../../agent-result/definitions/starter/answer';
import { readContract } from '../../shared/planning/contract-items';
import type { StepContext } from '../../step-core';
import { ARTIFACTS } from '../../contract/artifacts';
import type { Escalated } from '../../shared/subtasks/subtask-ops';
import { StarterInbox } from './starter-inbox';
import type { PlanChange } from './starter-actions';
import type { PlannerChange } from './planner-changes';

const AT = '2026-01-01T00:00:00.000Z';
const parent = { key: 'epic' } as RunEntity;
const ctx = { opened: { run: parent, startedAt: AT }, options: {} } as unknown as StepContext;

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

/** The parent's documents and the subtask runs, as far as the inbox reads them. */
function world(options: {
  reports?: Record<string, unknown>;
  asking?: string[];
  needs?: string[];
  held?: string[];
  answers?: (task: Subtask) => StarterAnswerResult | Escalated | null | 'closed';
  taken?: string[];
  changes?: PlannerChange[];
}) {
  const documents: Record<string, string> = {
    [`epic/${ARTIFACTS.starterTaken.kind}`]: JSON.stringify(options.taken ?? []),
    ...(options.changes
      ? { [`epic/${ARTIFACTS.plannerChanges.kind}`]: ARTIFACTS.plannerChanges.format(options.changes) }
      : {}),
    [`epic/${ARTIFACTS.requirementList.kind}`]: ARTIFACTS.requirementList.format([{ id: 'R1', text: 'one' }]),
    ...Object.fromEntries(
      Object.entries(options.reports ?? {}).map(([id, report]) => [
        `epic-${id}/${ARTIFACTS.starterReport.kind}`,
        JSON.stringify(report),
      ]),
    ),
  };
  const asked: string[] = [];
  const lines: { key: string; text: string }[] = [];
  const revisions: PlanChange[][] = [];
  const subtasks = {
    find: async (_run: RunEntity, id: string) => ({ key: `epic-${id}`, currentStep: 'implement' }),
    pending: async (child: RunEntity) => ((options.asking ?? []).includes(child.key) ? {} : null),
    needsOf: async (child: RunEntity) => ((options.needs ?? []).includes(child.key) ? [{ id: 'x', what: 'y' }] : []),
    held: async (child: RunEntity) => (options.held ?? []).includes(child.key),
    answer: async (_opened: unknown, child: RunEntity, given: Subtask) => {
      asked.push(child.key);
      const turn = options.answers?.(given) ?? null;
      return turn === 'closed' ? turn : { given: turn, open: ['which field?'], ids: ['which field?'] };
    },
    recordRevisions: async (_run: RunEntity, changes: PlanChange[]) => void revisions.push(changes),
  };
  const reader = {
    reread: async (key: string, artifact: { kind: string; parse: (body: string) => unknown }) => {
      const body = documents[`${key}/${artifact.kind}`];
      return body === undefined ? null : artifact.parse(body);
    },
  };
  const chat = { appendEntry: async (_key: string, entry: { key: string; text: string }) => void lines.push(entry) };
  const deps = { subtasks, reader, docs: { ofRun: async () => new Map() }, chat };
  return { inbox: new StarterInbox(deps as never), asked, revisions, lines };
}

const tasks = (): Subtask[] => [task('a', 'running', { covers: ['R1'] }), task('b', 'waiting'), task('c', 'running')];

describe('StarterInbox reports', () => {
  const report = [
    { key: 'plan-1', decisions: [{ item: 'api', text: 'Ids are numbers.' }], outOfScope: [] },
    { key: 'implement-2', decisions: [], outOfScope: [{ what: 'the docs', needed: false, files: ['docs/a.md'] }] },
  ];

  it('writes the decisions of an open task to the contract with its time, without asking anyone', async () => {
    const { inbox, asked } = world({ reports: { a: report } });

    const pass = await inbox.take(ctx, tasks(), '- api (owner a): the api\n', []);

    expect(readContract(pass.contract).decisions).toEqual([{ task: 'a', at: AT, text: 'api: Ids are numbers.' }]);
    expect(pass.taken).toEqual(['epic-a/plan-1', 'epic-a/implement-2']);
    expect(asked).toEqual([]);
  });

  it('takes a report once', async () => {
    const { inbox } = world({ reports: { a: report }, taken: ['epic-a/plan-1', 'epic-a/implement-2'] });

    const pass = await inbox.take(ctx, tasks(), '- api (owner a): the api\n', []);

    expect(pass.contract).toBe('- api (owner a): the api\n');
    expect(pass.taken).toBeNull();
  });

  it('does not read the report of a task that is settled', async () => {
    const merged = [task('a', 'merged'), task('b', 'waiting')];
    const { inbox } = world({ reports: { a: report } });

    expect((await inbox.take(ctx, merged, '', [])).taken).toBeNull();
  });
});

describe('StarterInbox asks', () => {
  it('asks the planner for one waiting task per pass and records the changes of its answer', async () => {
    const { inbox, asked, revisions } = world({
      asking: ['epic-a', 'epic-c'],
      answers: () => ({
        decision: 'b takes the docs.',
        waitFor: [{ id: 'b', what: 'the docs' }],
        changeTask: [{ id: 'b', reason: 'a hands the docs over', files: ['b.ts', 'docs.md'] }],
      }),
    });

    const pass = await inbox.take(ctx, tasks(), '- api (owner a): the api\n', []);

    expect(asked).toEqual(['epic-a']);
    expect(pass.asks).toEqual([]);
    expect(pass.tasks.find((item) => item.id === 'b')?.files).toEqual(['b.ts', 'docs.md']);
    expect(readContract(pass.contract).decisions).toEqual([{ task: 'a', at: AT, text: 'b takes the docs.' }]);
    expect(revisions).toEqual([[expect.objectContaining({ taskId: 'b', reason: 'a hands the docs over' })]]);
  });

  it('turns a part nobody owns into a new task, which is appended and not dropped', async () => {
    const { inbox } = world({
      asking: ['epic-a'],
      answers: () => ({
        decision: 'A new task does the docs.',
        waitFor: [{ id: 'docs', what: 'the docs' }],
        addTask: [
          {
            id: 'docs',
            title: 'Docs',
            depends: [],
            files: ['docs.md'],
            proof: 'docs.spec.ts',
            description: 'd',
            covers: [],
          },
        ],
      }),
    });

    const pass = await inbox.take(ctx, tasks(), '- api (owner a): the api\n', []);

    expect(pass.tasks.map((item) => item.id)).toEqual(['a', 'b', 'c', 'docs']);
  });

  it('leaves a task alone that waits for a sibling or has a question open for the person', async () => {
    const { inbox, asked } = world({
      asking: ['epic-a', 'epic-c'],
      needs: ['epic-a'],
      answers: () => ({ decision: 'x' }),
    });

    await inbox.take(ctx, tasks(), '', ['c']);

    expect(asked).toEqual([]);
  });

  it('does not ask the planner about a part whose start the door refused as held', async () => {
    const { inbox, asked } = world({ asking: ['epic-a'], held: ['epic-a'], answers: () => ({ decision: 'x' }) });

    const pass = await inbox.take(ctx, tasks(), '- api (owner a): the api\n', []);

    expect(asked).toEqual([]);
    expect(pass).toMatchObject({ asks: [], contract: '- api (owner a): the api\n' });
  });

  it('puts the question to the person who started the run when the planner gave no usable answer', async () => {
    const { inbox } = world({ asking: ['epic-a'], answers: () => null });

    const pass = await inbox.take(ctx, tasks(), '- api (owner a): the api\n', []);

    expect(pass.asks).toHaveLength(1);
    expect(pass.asks[0].question).toContain('Subtask a asks:');
    expect(pass.tasks).toEqual(tasks());
  });

  it('asks the next waiting part when the turn of the first finds its questions closed, and applies nothing of that turn', async () => {
    const { inbox, asked, revisions } = world({
      asking: ['epic-a', 'epic-b'],
      answers: (given) => (given.id === 'a' ? 'closed' : { escalate: 'Which one?' }),
    });

    const pass = await inbox.take(ctx, tasks(), '- api (owner a): the api\n', []);

    expect(asked).toEqual(['epic-a', 'epic-b']);
    expect(pass.asks).toHaveLength(1);
    expect(pass.asks[0].question).toContain('Subtask b asks:');
    expect(pass.contract).toBe('- api (owner a): the api\n');
    expect(revisions).toEqual([]);
  });

  it('holds an escalation with the words of the planner, applies no decision and asks the task no more while it is open', async () => {
    const { inbox, asked, revisions } = world({
      asking: ['epic-a'],
      answers: () => ({ escalate: 'Should the api use numbers or text for ids?' }),
    });

    const pass = await inbox.take(ctx, tasks(), '- api (owner a): the api\n', []);

    expect(pass.asks).toHaveLength(1);
    expect(pass.asks[0].question).toContain('Subtask a asks:');
    expect(pass.asks[0].question).toContain('Should the api use numbers or text for ids?');
    expect(pass.asks[0].parts.sides).toEqual([
      { who: 'epic planner', text: 'Should the api use numbers or text for ids?' },
    ]);
    expect(pass.contract).toBe('- api (owner a): the api\n');
    expect(pass.tasks).toEqual(tasks());
    expect(revisions).toEqual([]);

    await inbox.take(ctx, tasks(), '', ['a']);
    expect(asked).toEqual(['epic-a']);
  });

  it('keeps a started task as it is when the answer would change it', async () => {
    const { inbox, revisions } = world({
      asking: ['epic-a'],
      answers: () => ({ decision: 'Rewrite c.', changeTask: [{ id: 'c', reason: 'wrong', title: 'New' }] }),
    });

    const pass = await inbox.take(ctx, tasks(), '- api (owner a): the api\n', []);

    expect(pass.tasks).toEqual(tasks());
    expect(revisions).toEqual([[]]);
  });
});

describe('StarterInbox planner changes', () => {
  const added = {
    id: 'docs',
    title: 'Docs',
    depends: [],
    files: ['docs.md'],
    proof: 'docs.spec.ts',
    description: 'd',
    covers: ['R2'],
  };
  const change = (key: string, answer: StarterAnswerResult): PlannerChange => ({
    key,
    at: AT,
    source: 'A person asked',
    answer,
  });

  it('takes a pending change once at the pass start, records its revision with its source and its key', async () => {
    const changes = [change('message-1', { decision: 'Docs get a task.', requirements: ['two'], addTask: [added] })];
    const { inbox, revisions, lines } = world({ changes });

    const pass = await inbox.take(ctx, tasks(), '- api (owner a): the api\n', []);

    expect(pass.tasks.map((item) => item.id)).toEqual(['a', 'b', 'c', 'docs']);
    expect(pass.requirements.map((item) => item.id)).toEqual(['R1', 'R2']);
    expect(pass.stored.requirements.map((item) => item.id)).toEqual(['R1']);
    expect(pass.taken).toEqual(['message-1']);
    expect(revisions).toEqual([
      [expect.objectContaining({ taskId: 'docs', reason: 'A person asked: Docs get a task.' })],
    ]);
    expect(lines).toEqual([]);

    const again = world({ changes, taken: ['message-1'] });
    const second = await again.inbox.take(ctx, tasks(), '', []);
    expect(second.tasks).toEqual(tasks());
    expect(second.taken).toBeNull();
  });

  it('writes one chat line for a change that is refused, and applies only its decision', async () => {
    const changes = [change('message-2', { decision: 'Drop it.', dropTask: [{ id: 'zz', reason: 'gone' }] })];
    const { inbox, revisions, lines } = world({ changes });

    const pass = await inbox.take(ctx, tasks(), '- api (owner a): the api\n', []);

    expect(pass.tasks).toEqual(tasks());
    expect(readContract(pass.contract).decisions).toEqual([{ task: 'planner', at: AT, text: 'Drop it.' }]);
    expect(pass.taken).toEqual(['message-2']);
    expect(revisions).toEqual([[]]);
    expect(lines).toEqual([
      expect.objectContaining({ text: 'A person asked: the change was not made: dropTask: no task has the id zz' }),
    ]);
  });

  it("refuses an answer to a part's question that adds the id of a part the list dropped in this pass, not yet closed", async () => {
    const dropped = { taskId: 'c', status: 'waiting' };
    const addTask = [
      { id: 'c', title: 'Task c', description: 'Does c', depends: [], files: ['c.ts'], proof: 'c.spec.ts', covers: [] },
    ];
    const { inbox, lines } = world({ asking: ['epic-a'], answers: () => ({ decision: 'b keeps the docs.', addTask }) });

    const pass = await inbox.take(
      ctx,
      [task('a', 'running', { covers: ['R1'] }), task('b', 'waiting')],
      '',
      [],
      [dropped],
    );

    expect(pass.tasks.map((item) => item.id)).toEqual(['a', 'b']);
    expect(lines).toEqual([expect.objectContaining({ key: `planner-change-refused-answer-a-${AT}` })]);
  });

  it('has a pass to run while a change waits, and none once it is taken', async () => {
    const changes = [change('message-1', { decision: 'x' })];

    expect(await world({ changes }).inbox.pending(parent, tasks())).toBe(true);
    expect(await world({ changes, taken: ['message-1'] }).inbox.pending(parent, tasks())).toBe(false);
  });

  it("refuses an answer to a part's question that adds a task under the id of a part that has ended, and says so in the chat", async () => {
    const ended = { key: 'epic-c', taskId: 'c', status: 'done' } as RunEntity;
    const addTask = [
      { id: 'c', title: 'Task c', description: 'Does c', depends: [], files: ['c.ts'], proof: 'c.spec.ts', covers: [] },
    ];
    const { inbox, lines } = world({ asking: ['epic-a'], answers: () => ({ decision: 'b keeps the docs.', addTask }) });

    const pass = await inbox.take(
      ctx,
      [task('a', 'running', { covers: ['R1'] }), task('b', 'waiting')],
      '',
      [],
      [ended],
    );

    expect(pass.tasks.map((item) => item.id)).toEqual(['a', 'b']);
    expect(lines).toEqual([
      expect.objectContaining({
        text: 'Subtask a asked for it: the change was not made: c belongs to a part that has ended: give the new task another id',
      }),
    ]);
  });
});
