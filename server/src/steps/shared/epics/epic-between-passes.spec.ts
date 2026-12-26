import { DataSource } from 'typeorm';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { writeRunState } from '../../../history/run-state';
import { RunRepository } from '../../../history/runs/run.repository';
import { measureStatements } from '../../../testing/query-count.spec-helpers';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import { reviewResultOf } from '../../contract/artifacts';
import { betweenPasses, takesMain, takesMainOf } from './epic-between-passes';

function epic(change: Parameters<typeof writeRunState>[1]): RunEntity {
  const run = {
    key: 'f1',
    epicAt: '2026-01-01T00:00:00.000Z',
    currentStep: 'implement',
    stateReason: null,
    mergeOutcome: null,
  } as RunEntity;
  writeRunState(run, change);
  return run;
}

const reason = (code: string) => ({ code, message: 'why' });

describe('betweenPasses', () => {
  it.each([
    ['waits for running subtasks', { status: 'waiting', currentStep: 'implement', reason: reason('SUBTASKS_RUNNING') }],
    ['waits for a waiting subtask', { status: 'waiting', currentStep: 'implement', reason: reason('SUBTASK_WAITING') }],
    ['is blocked by a subtask', { status: 'waiting', currentStep: 'implement', reason: reason('SUBTASK_BLOCKED') }],
  ])('is true for an epic that %s', (_name, change) => {
    expect(betweenPasses(epic(change))).toBe(true);
  });

  it.each([
    ['runs', { status: 'running', currentStep: 'implement' }],
    ['is blocked for another reason', { status: 'failed', currentStep: 'implement', reason: reason('CHECK_FAILED') }],
    ['waits at another step', { status: 'waiting', currentStep: 'checks', reason: reason('SUBTASKS_RUNNING') }],
  ])('is false for an epic that %s', (_name, change) => {
    expect(betweenPasses(epic(change))).toBe(false);
  });
});

describe('takesMain', () => {
  const asksPlanner = { status: 'waiting', currentStep: 'implement', reason: reason('ASKS_PLANNER') } as const;
  const waitsForMain = { status: 'waiting', currentStep: 'implement', reason: reason('WAITS_FOR_MAIN') } as const;
  const needsAnswers = { status: 'waiting', currentStep: 'implement', facts: { needsAnswers: true } } as const;

  /** The documents of the epic by kind: the latest body of each. */
  const documentsOf = (stored: Record<string, string> = {}) =>
    ({
      latestBody: (_key: string, kind: string) => Promise.resolve(stored[kind] ?? null),
      latestDocuments: (_ids: number[], kinds: string[]) =>
        Promise.resolve(kinds.filter((kind) => kind in stored).map((kind) => ({ kind, body: stored[kind] }))),
      latestDocument: () => Promise.resolve(null),
      latestCreatedAt: () => Promise.resolve(null),
      revisionsOfKind: () => Promise.resolve([]),
      revisionsOfKindOf: () => Promise.resolve(new Map()),
    }) as unknown as DocumentRepository;
  const runs = { children: () => Promise.resolve(new Map()) };
  const takes = (stored: Record<string, string>, change: Parameters<typeof epic>[0], base: Partial<RunEntity> = {}) =>
    takesMain(documentsOf(stored), runs, { ...epic(change), ...base });
  const open = JSON.stringify([{ id: 'a', status: 'waiting' }]);
  const settledList = JSON.stringify([{ id: 'a', status: 'merged' }]);

  it.each([
    ['waits for running subtasks', { status: 'waiting', currentStep: 'implement', reason: reason('SUBTASKS_RUNNING') }],
    ['is blocked by a subtask', { status: 'waiting', currentStep: 'implement', reason: reason('SUBTASK_BLOCKED') }],
    ['waits for the planner on a question', asksPlanner],
    ['waits for answers', needsAnswers],
    ['waits for a green main', waitsForMain],
  ])('is true for an epic that %s', async (_name, change) => {
    expect(await takes({ subtasks: open }, change)).toBe(true);
  });

  it.each([
    ['runs', { status: 'running', currentStep: 'implement' }],
    ['waits for the planner at another step', { ...asksPlanner, currentStep: 'checks' }],
    ['waits for a green main at another step', { ...waitsForMain, currentStep: 'checks' }],
  ])('is false for an epic that %s', async (_name, change) => {
    expect(await takes({ subtasks: open }, change)).toBe(false);
  });

  it('is false for a run whose plan did not split', async () => {
    expect(await takes({ subtasks: open }, asksPlanner, { epicAt: null })).toBe(false);
  });

  it.each([
    ['a parked conflict of its own branch', { rebase_conflict: 'pending\n', subtasks: open }],
    ['a defect return it fixes with every part settled', { return: 'fix it', subtasks: settledList }],
    ['a resolution round', { epic_round: 'open\n', return: 'fix it', subtasks: open }],
  ])('is false for an epic that waits on a question of its own agent: %s', async (_name, stored) => {
    expect(await takes(stored, asksPlanner)).toBe(false);
  });

  it('is false for an epic that waits for a green main on a parked conflict of its own agent', async () => {
    expect(await takes({ rebase_conflict: 'pending\n', subtasks: open }, waitsForMain)).toBe(false);
  });

  it('is true for an epic that waits on the question of a gap with every part settled and return notes', async () => {
    const stored = { return: 'fix it', subtasks: settledList, subtask_questions: '- Which type are the ids?\n' };
    expect(await takes(stored, asksPlanner)).toBe(true);
  });

  it('leaves betweenPasses false for a question, so a question never resumes the epic', () => {
    expect(betweenPasses(epic(asksPlanner))).toBe(false);
    expect(betweenPasses(epic(needsAnswers))).toBe(false);
  });
});

/** The statements that read the documents table: other work of the database in the meantime is not the read under test. */
const documentReads = (counted: { text: string }[]) => counted.filter(({ text }) => text.includes('"documents"'));

describe('takesMainOf', () => {
  const open = JSON.stringify([{ id: 'a', status: 'waiting' }]);
  const settledList = JSON.stringify([{ id: 'a', status: 'merged' }]);
  const stateOf = (code: string | null) =>
    ({
      status: code === null ? 'running' : 'waiting',
      currentStep: 'implement',
      ...(code === null ? {} : { reason: reason(code) }),
    }) as const;

  /** Epics in the states the main move tells apart, each with the documents its routing reads. */
  const EPICS: { name: string; code: string | null; stored: Record<string, string>; takes: boolean }[] = [
    { name: 'between-passes', code: 'SUBTASKS_RUNNING', stored: {}, takes: true },
    { name: 'asking-split', code: 'ASKS_PLANNER', stored: { subtasks: open }, takes: true },
    { name: 'main-split', code: 'WAITS_FOR_MAIN', stored: { subtasks: open }, takes: true },
    {
      name: 'gap-question',
      code: 'ASKS_PLANNER',
      stored: { return: 'fix it', subtasks: settledList, subtask_questions: '- Which type are the ids?\n' },
      takes: true,
    },
    {
      name: 'agent-notes',
      code: 'ASKS_PLANNER',
      stored: { subtasks: open, return: 'fix it', epic_round: 'open\n' },
      takes: false,
    },
    {
      name: 'agent-conflict',
      code: 'WAITS_FOR_MAIN',
      stored: { subtasks: open, rebase_conflict: 'pending\n' },
      takes: false,
    },
    { name: 'running', code: null, stored: { subtasks: open }, takes: false },
  ];

  async function seeded(epics: typeof EPICS) {
    const db = await repositoryDatabase();
    const runs = db.app.get(RunRepository);
    const documents = db.app.get(DocumentRepository);
    const rows: RunEntity[] = [];
    for (const { name, code, stored } of epics) {
      const run = runs.newWaitingRun(name, null, 'ada');
      run.epicAt = '2026-01-01T00:00:00.000Z';
      writeRunState(run, stateOf(code));
      await storeRun(runs, run);
      for (const [kind, body] of Object.entries(stored)) await documents.putDocument(run, kind, body);
      rows.push((await runs.findRun(name)) as RunEntity);
    }
    return { db, runs, documents, rows };
  }

  it('gives each epic the answer takesMain gives, with the documents of all of them read in one statement', async () => {
    const { db, runs, documents, rows } = await seeded(EPICS);
    try {
      const { result, counted } = await measureStatements(db.app.get(DataSource), () =>
        takesMainOf(documents, runs, rows),
      );
      expect(documentReads(counted)).toHaveLength(1);
      for (const [index, { name, takes }] of EPICS.entries()) {
        expect([name, result.has(name)]).toEqual([name, takes]);
        expect(await takesMain(documents, runs, rows[index])).toBe(takes);
      }
    } finally {
      await db.close();
    }
  });

  it('sends no statement for epics that are between passes or run, and for none', async () => {
    const { db, runs, documents, rows } = await seeded(
      EPICS.filter(({ code }) => code === null || code === 'SUBTASKS_RUNNING'),
    );
    try {
      const { result, counted } = await measureStatements(db.app.get(DataSource), async () => [
        await takesMainOf(documents, runs, rows),
        await takesMainOf(documents, runs, []),
      ]);
      expect(documentReads(counted)).toEqual([]);
      expect([...result[0]]).toEqual(['between-passes']);
      expect(result[1].size).toBe(0);
    } finally {
      await db.close();
    }
  });
});

describe('takesMainOf on the gap path', () => {
  /** A settle time later than the reviews the specs store: the review was recorded while the last part still ran. */
  const LATER = '2999-01-01T00:00:00.000Z';
  const parts = JSON.stringify([
    { id: 'a', status: 'merged' },
    { id: 'b', status: 'skipped' },
  ]);
  const review = reviewResultOf('requirements');

  /** Epics that wait on a question after a requirements return, each with a merged part and a skipped part. */
  async function seeded(count: number) {
    const db = await repositoryDatabase();
    const runs = db.app.get(RunRepository);
    const documents = db.app.get(DocumentRepository);
    const rows: RunEntity[] = [];
    for (let index = 0; index < count; index++) {
      const key = `gap-${index}`;
      const run = runs.newWaitingRun(key, null, 'ada');
      run.epicAt = '2026-01-01T00:00:00.000Z';
      writeRunState(run, { status: 'waiting', currentStep: 'implement', reason: reason('ASKS_PLANNER') });
      await storeRun(runs, run);
      await documents.putDocument(run, 'subtasks', parts);
      await documents.putDocument(
        run,
        review.kind,
        review.format({
          decision: 'return',
          review: 'Checked.',
          summary: [],
          requirements: [{ id: 'R1', status: 'missing', note: 'not done' }],
        }),
      );
      await documents.putDocument(run, 'return', 'requirements returned the change\n');
      const part = await runs.openSubtask(`${key}-a`, run.id, 'a');
      await storeRun(runs, Object.assign(part, { doneAt: LATER }));
      rows.push((await runs.findRun(key)) as RunEntity);
    }
    return { db, runs, documents, rows };
  }

  /** The single form for one epic with `parts` merged parts. */
  async function singleCounted(parts: number) {
    const { db, runs, documents, rows } = await seeded(1);
    try {
      const [epicRow] = rows;
      for (let index = 1; index < parts; index++) {
        const part = await runs.openSubtask(`gap-0-${index}`, epicRow.id, `p${index}`);
        await storeRun(runs, Object.assign(part, { doneAt: LATER }));
      }
      const { result, counted: statements } = await measureStatements(db.app.get(DataSource), () =>
        takesMain(documents, runs, epicRow),
      );
      return { taken: result, statements: statements.length };
    } finally {
      await db.close();
    }
  }

  async function counted(count: number) {
    const { db, runs, documents, rows } = await seeded(count);
    try {
      const { result, counted: statements } = await measureStatements(db.app.get(DataSource), () =>
        takesMainOf(documents, runs, rows),
      );
      const single = await Promise.all(rows.map((row) => takesMain(documents, runs, row)));
      return { taken: rows.map((row) => result.has(row.key)), single, statements: statements.length };
    } finally {
      await db.close();
    }
  }

  it('takes the epic of a gap that the settle time of its parts opens, as takesMain does, with the same statements for 1 and 3 epics', async () => {
    const one = await counted(1);
    const three = await counted(3);
    expect(one.taken).toEqual([true]);
    expect(three.taken).toEqual([true, true, true]);
    expect(three.single).toEqual(three.taken);
    expect(three.statements).toBe(one.statements);
  });

  it('sends the same statements for the single form of an epic whose gap needs the settle time of 1 part and of 3', async () => {
    const one = await singleCounted(1);
    const three = await singleCounted(3);
    expect(one.taken).toBe(true);
    expect(three.taken).toBe(true);
    expect(three.statements).toBe(one.statements);
  });
});
