import type { DocumentEntity } from '../../../history/entities';
import type { TaskEntry } from '../../../contract/api';
import {
  belongsToVisit,
  decisionsOf,
  interruptionOf,
  mergeQueueOf,
  shownNote,
  sourceNotes,
  withWaits,
  taskEntries,
  taskLine,
  taskView,
  documentView,
  visitLogMessages,
  withoutServerRecords,
  type TaskRuns,
} from './documents';
import { logMessages } from '../../../contract/readable-log/readable-log';
import { runtimeFor } from '../../../integrations/agent-runtime/agent-runtime.registry';
import { STEP_KINDS } from '../run-view.types';

const READY = { code: 'READY_TO_MERGE', message: 'ready', on: 'merge' as const };

describe('belongsToVisit', () => {
  const kinds = ['return', 'issues'];

  it('shows a document of the visit', () => {
    expect(belongsToVisit({ stepStatId: 2, kind: 'return' } as DocumentEntity, 2, kinds, true)).toBe(true);
  });

  it('shows the reviews of the three reviewers and of the retired ones of an old run in a code-review visit', () => {
    const review = STEP_KINDS['code-review'] ?? [];
    for (const name of ['requirements', 'code', 'behavior', 'quality', 'regressions', 'security', 'performance']) {
      expect(belongsToVisit({ stepStatId: 2, kind: `review_${name}` } as DocumentEntity, 2, review, true)).toBe(true);
    }
  });

  it('shows a questions-to-parts document stored outside a visit on the latest visit only', () => {
    const stored = { stepStatId: 0, kind: 'subtask_questions' } as DocumentEntity;
    expect(belongsToVisit(stored, 2, ['subtask_questions'], true)).toBe(true);
    expect(belongsToVisit(stored, 1, ['subtask_questions'], false)).toBe(false);
  });

  it('leaves the issues document out, even when its kind is asked for', () => {
    expect(belongsToVisit({ stepStatId: 2, kind: 'issues' } as DocumentEntity, 2, kinds, true)).toBe(true);
  });
});

describe('taskEntries', () => {
  const doc = (kind: string, body: string) => ({ kind, body }) as DocumentEntity;
  const task = (id: string, depends: string[]) => ({
    id,
    title: id.toUpperCase(),
    description: '',
    depends,
    files: [`${id}.ts`],
    proof: `${id}.spec.ts`,
    status: 'pending',
  });
  const approved = doc('requirements', JSON.stringify({ plan: { items: ['x'], decision: 'approve' } }));

  it('lists the tasks flat in plan order, each waiting task with the titles it waits for', () => {
    const tasks = doc(
      'subtasks',
      JSON.stringify([
        task('a', []),
        task('b', ['a']),
        task('c', []),
        task('d', ['b', 'c', 'gone']),
        { ...task('e', ['a']), status: 'merged' },
      ]),
    );
    const entries = taskEntries([approved, tasks]);
    expect(entries.map((entry) => entry.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(entries.map((entry) => entry.index)).toEqual([0, 1, 2, 3, 4]);
    expect(entries.map((entry) => entry.waitsFor)).toEqual([[], ['A'], [], ['B', 'C', 'gone'], undefined]);
    expect(entries[0]).not.toHaveProperty('layer');
  });

  it('shows the wait of a running task from its own run, and not a stored wait once the run goes on', () => {
    const tasks = doc('subtasks', JSON.stringify([{ ...task('c', []), status: 'running', note: 'c waits for a: x' }]));
    const run = { key: 'p-1-c', state: 'waiting' as const, currentStep: 'implement', usd: 0, durationMs: 0 };
    const waits = { ...run, stateReason: { code: 'SUBTASK_WAITING', message: 'waiting for a: x' } };
    expect(taskEntries([approved, tasks], new Map([['c', waits]]))[0]?.note).toBe('c waits for a: x');
    expect(
      taskEntries([approved, tasks], new Map([['c', { ...run, state: 'working' as const }]]))[0]?.note,
    ).toBeUndefined();
  });

  it.each([
    'c asks its own planner: which format?',
    'c asks the planner of the parent: hands back: cache',
    'c waits for the agent limit; next try at noon',
  ])('hides a stored wait after resumption: %s', (note) => {
    const tasks = doc('subtasks', JSON.stringify([{ ...task('c', []), status: 'running', note }]));
    const run = { key: 'p-1-c', state: 'working' as const, currentStep: 'implement', usd: 0, durationMs: 0 };
    expect(taskEntries([approved, tasks], new Map([['c', run]]))[0]?.note).toBeUndefined();
  });

  it('keeps an ordinary stored delivery note when the child resumes', () => {
    const note = 'rebased onto the epic';
    const tasks = doc('subtasks', JSON.stringify([{ ...task('c', []), status: 'running', note }]));
    const run = { key: 'p-1-c', state: 'working' as const, currentStep: 'implement', usd: 0, durationMs: 0 };
    expect(taskEntries([approved, tasks], new Map([['c', run]]))[0]?.note).toBe(note);
  });

  it('gives a running task no waitsFor, and a task whose dependencies merged an empty one', () => {
    const tasks = doc(
      'subtasks',
      JSON.stringify([{ ...task('a', []), status: 'merged' }, task('b', ['a']), task('c', [])]),
    );
    const run = { key: 'p-1-c', state: 'working' as const, currentStep: 'implement', usd: 0, durationMs: 0 };
    const entries = taskEntries([approved, tasks], new Map([['c', run]]));
    expect(entries.map((entry) => entry.waitsFor)).toEqual([undefined, [], undefined]);
  });

  it('computes waitsFor from the shown statuses, not the plan statuses', () => {
    const tasks = doc('subtasks', JSON.stringify([task('a', []), task('b', ['a'])]));
    const merged = {
      key: 'p-1-a',
      state: 'done' as const,
      outcome: 'merged' as const,
      currentStep: 'merge',
      usd: 0,
      durationMs: 0,
    };
    const entries = taskEntries([approved, tasks], new Map([['a', merged]]));
    expect(entries.map((entry) => [entry.status, entry.waitsFor])).toEqual([
      ['merged', undefined],
      ['waiting', []],
    ]);
  });

  it('shows nothing before plan-improve approved the plan, or without tasks', () => {
    const tasks = doc('subtasks', JSON.stringify([task('a', [])]));
    const unapproved = doc('requirements', JSON.stringify({ plan: { items: ['x'], decision: null } }));
    expect(taskEntries([unapproved, tasks])).toEqual([]);
    expect(taskEntries([approved, doc('subtasks', '[]\n')])).toEqual([]);
    expect(taskEntries([approved])).toEqual([]);
  });
});

describe('taskLine', () => {
  const doc = (kind: string, body: string) => ({ kind, body }) as DocumentEntity;
  const task = (id: string, status: string) => ({
    id,
    title: id,
    description: '',
    depends: [],
    files: [],
    proof: '',
    status,
  });
  const approved = doc('requirements', JSON.stringify({ plan: { items: ['x'], decision: 'approve' } }));
  const tasks = doc('subtasks', JSON.stringify([task('a', 'merged'), task('b', 'running'), task('c', 'waiting')]));

  it('sums the tasks up once the run is at implement', () => {
    expect(taskLine([approved, tasks], 'implement')).toBe('Split: 3 tasks · 1 merged · 1 running');
    expect(taskLine([approved, tasks], 'checks')).toBe('Split: 3 tasks · 1 merged · 1 running');
  });

  it('says nothing before implement, or for a run without tasks', () => {
    expect(taskLine([approved, tasks], 'plan-improve')).toBeNull();
    expect(taskLine([approved], 'implement')).toBeNull();
  });
});

describe('decisionsOf', () => {
  const tasks = [{ id: 'a', title: 'Store times' }] as Parameters<typeof decisionsOf>[1];
  const contract =
    'api:\n- r1 (owner a): GET /x\n\ndecisions:\n- subtask a at 2026-11-21T08:18:04.107Z: r1: store UTC\n  in the column\n- the plan keeps one table\n- subtask zz: unknown task\n\nrisks:\n- none\n';

  it('gives the task title, time, words, task id and item id of each entry', () => {
    expect(decisionsOf(contract, tasks)[0]).toEqual({
      task: 'Store times',
      at: '2026-11-21T08:18:04.107Z',
      text: 'store UTC\nin the column',
      taskId: 'a',
      item: 'r1',
    });
  });

  it('says Plan for a line with no task, a null time and no item, and the task id for an unknown title', () => {
    const [, plan, unknown] = decisionsOf(contract, tasks);
    expect(plan).toEqual({ task: 'Plan', at: null, text: 'the plan keeps one table', taskId: '', item: null });
    expect(unknown).toMatchObject({ task: 'zz', taskId: 'zz', text: 'unknown task' });
  });

  it('is empty without a decisions: block or without entries', () => {
    expect(decisionsOf(null, tasks)).toEqual([]);
    expect(decisionsOf('api:\n- GET /x\n', tasks)).toEqual([]);
    expect(decisionsOf('decisions:\n', tasks)).toEqual([]);
  });
});

describe('taskView', () => {
  const doc = (kind: string, body: string) => ({ kind, body }) as DocumentEntity;
  const task = (id: string, status: string) => ({
    id,
    title: id.toUpperCase(),
    description: '',
    depends: [],
    files: [],
    proof: '',
    status,
  });
  const approved = doc('requirements', JSON.stringify({ plan: { items: ['x'], decision: 'approve' } }));

  it('adds the own run of a task, the merge queue in plan order', () => {
    const subtasks = doc('subtasks', JSON.stringify([task('a', 'green'), task('b', 'running'), task('c', 'green')]));
    const run: TaskRuns extends Map<string, infer R> ? R : never = {
      key: 'p-1-b',
      state: 'working',
      currentStep: 'implement',
      usd: 0.5,
      durationMs: 1000,
    };
    const green = (key: string): typeof run => ({ ...run, key, state: 'waiting', stateReason: READY });

    const view = taskView(
      [approved, subtasks],
      'implement',
      new Map([
        ['a', green('p-1-a')],
        ['b', run],
        ['c', green('p-1-c')],
      ]),
    );

    expect(view.tasks?.map((item) => item.run)).toEqual([green('p-1-a'), run, green('p-1-c')]);
    expect(view.mergeQueue).toEqual([
      { id: 'a', title: 'A' },
      { id: 'c', title: 'C' },
    ]);
  });

  it('leaves the merge queue out when there is none', () => {
    const view = taskView([approved, doc('subtasks', JSON.stringify([task('a', 'running')]))], 'implement');

    expect(view).not.toHaveProperty('mergeQueue');
  });

  it('shows the own state of the run, not the stored copy', () => {
    const run = { key: 'p-1-a', state: 'working' as const, currentStep: 'implement', usd: 0, durationMs: 0 };
    const subtasks = doc('subtasks', JSON.stringify([task('a', 'blocked'), task('b', 'merged'), task('c', 'running')]));

    const view = taskView([approved, subtasks], 'implement', new Map([['a', run]]));

    expect(view.tasks?.map((item) => item.status)).toEqual(['running', 'merged', 'waiting']);
  });

  it('reads a task the parent merged as merged, and lists a done run with no outcome in the merge queue', () => {
    const run = { key: 'p-1-a', currentStep: 'commit', usd: 0, durationMs: 0 };
    const subtasks = doc('subtasks', JSON.stringify([task('a', 'running'), task('b', 'merged')]));

    const view = taskView(
      [approved, subtasks],
      'implement',
      new Map([
        ['a', { ...run, state: 'waiting' as const, stateReason: READY }],
        ['b', { ...run, key: 'p-1-b', state: 'done' as const, outcome: 'merged' as const }],
      ]),
    );

    expect(view.mergeQueue).toEqual([{ id: 'a', title: 'A' }]);
    expect(view.tasks?.map((item) => item.status)).toEqual(['green', 'merged']);
  });

  it('lists the merge queue in plan order, not dependency order', () => {
    const plan = [{ ...task('c', 'green'), depends: ['a'] }, task('d', 'green'), task('a', 'merged')];
    const run = { key: 'p-1-x', currentStep: 'done', usd: 0, durationMs: 0 };
    const runs: TaskRuns = new Map([
      ['c', { ...run, state: 'waiting', stateReason: READY }],
      ['d', { ...run, state: 'waiting', stateReason: READY }],
    ]);

    const view = taskView([approved, doc('subtasks', JSON.stringify(plan))], 'implement', runs);

    expect(view.mergeQueue?.map((item) => item.id)).toEqual(['c', 'd']);
  });
});

describe('withoutServerRecords', () => {
  const doc = (kind: string) => ({ kind }) as DocumentEntity;

  it('leaves out the stored result objects and the answer errors, and keeps the rendered documents', () => {
    const kept = [doc('plan'), doc('review_quality'), doc('implementation')];
    const records = [doc('plan_result'), doc('review_quality_result'), doc('answer_errors')];
    expect(withoutServerRecords([...kept, ...records])).toEqual(kept);
  });

  it('leaves out the plan chat', () => {
    expect(withoutServerRecords([doc('plan_chat'), doc('plan')])).toEqual([doc('plan')]);
  });

  it('leaves out an interruption note and keeps an error document', () => {
    expect(withoutServerRecords([doc('interruption'), doc('error')])).toEqual([doc('error')]);
  });
});

describe('interruptionOf', () => {
  const note = (stepStatId: number, kind: string, at: string) =>
    ({ kind, stepStatId, body: JSON.stringify({ at, relaunched: true }) }) as DocumentEntity;

  it('returns the note of the given visit only', () => {
    const documents = [
      note(2, 'interruption', 'two'),
      note(2, 'error', 'other kind'),
      note(3, 'interruption', 'three'),
    ];
    expect(interruptionOf(documents, 2)).toEqual({ at: 'two', relaunched: true });
    expect(interruptionOf(documents, 4)).toBeNull();
  });
});

describe('documentView', () => {
  const doc = (kind: string, body: string) => ({ kind, body, attempt: 1, createdAt: 'now' }) as DocumentEntity;

  it('shows a JSON handoff as ## <step> text', () => {
    const body = JSON.stringify([{ step: 'plan', body: '- a' }]);
    expect(documentView(doc('handoff', body)).body).toBe('## plan\n- a\n');
  });

  it('shows a Markdown handoff as stored and leaves other kinds untouched', () => {
    expect(documentView(doc('handoff', '## plan\n- a\n')).body).toBe('## plan\n- a\n');
    expect(documentView(doc('plan', '[{"step":"x","body":"y"}]')).body).toBe('[{"step":"x","body":"y"}]');
  });
});

describe('the one rule of the task section', () => {
  const line = (id: string, status: 'green' | 'waiting' | 'merged', depends: string[] = []): TaskEntry => ({
    id,
    index: 0,
    files: [],
    proof: '',
    title: `Task ${id}`,
    depends,
    status,
  });

  it('gives waitsFor to waiting lines by the titles of their unmet dependencies, and drops a stale one', () => {
    const lines = [line('a', 'green'), line('b', 'waiting', ['a']), { ...line('c', 'merged'), waitsFor: ['x'] }];
    expect(withWaits(lines).map((item) => item.waitsFor)).toEqual([undefined, ['Task a'], undefined]);
  });

  it('queues the green lines in line order', () => {
    expect(mergeQueueOf([line('a', 'green'), line('b', 'waiting'), line('c', 'green')])).toEqual([
      { id: 'a', title: 'Task a' },
      { id: 'c', title: 'Task c' },
    ]);
  });

  it('shows the live wait, else the plan note unless it is a stored wait', () => {
    const waiting = {
      state: 'waiting' as const,
      stateReason: { code: 'RUNTIME_LIMIT', message: 'limit' },
    };
    expect(shownNote('b', 'passed once', waiting)).toBe('b waits for the agent limit');
    expect(shownNote('b', 'passed once', { state: 'working' })).toBe('passed once');
    expect(shownNote('b', 'b waits for a: x', { state: 'working' })).toBeUndefined();
    expect(shownNote('b', 'b waits for a: x', undefined)).toBe('b waits for a: x');
  });

  it('keeps the notes the plan gives its tasks', () => {
    const plan = [
      { id: 'a', title: 'A', description: '', depends: [], files: [], proof: '', status: 'pending', note: 'one' },
      { id: 'b', title: 'B', description: '', depends: [], files: [], proof: '', status: 'pending' },
    ];
    const tasks = { kind: 'subtasks', body: JSON.stringify(plan) } as DocumentEntity;
    expect([...sourceNotes([tasks])]).toEqual([['a', 'one']]);
  });
});

describe('visitLogMessages', () => {
  it('reads the log documents joined by a newline, and leaves other kinds out', () => {
    const documents = [
      { kind: 'log', body: 'one' },
      { kind: 'issues', body: 'not a log' },
      { kind: 'log', body: 'two' },
    ];
    const read = runtimeFor('claude').logEvent;
    expect(visitLogMessages(documents, read)).toEqual(logMessages('one\ntwo', read));
  });

  it('is empty for a visit with no log document', () => {
    expect(visitLogMessages([{ kind: 'issues', body: 'x' }], runtimeFor('claude').logEvent)).toEqual([]);
  });

  it('reads a Codex record with the Codex reader and leaves it unread by the Claude reader', () => {
    const record = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'All done' } });
    const documents = [{ kind: 'log', body: record }];
    expect(visitLogMessages(documents, runtimeFor('codex').logEvent)).toEqual([
      { type: 'assistant', text: 'All done', code: null },
    ]);
    expect(visitLogMessages(documents, runtimeFor('claude').logEvent)).not.toEqual(
      visitLogMessages(documents, runtimeFor('codex').logEvent),
    );
  });
});
