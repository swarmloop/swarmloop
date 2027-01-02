import { DataSource } from 'typeorm';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { measureStatements } from '../../../testing/query-count.spec-helpers';
import { RunRepository } from '../../../history/runs/run.repository';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { ARTIFACTS } from '../../contract/artifacts';
import type { FlowItem } from '../../../contract/api';
import type { DocumentEntity } from '../../../history/entities';
import { readRecord } from './epic-copies';
import { holdFacts, markHolders } from './question-holds';
import { holdServices, seedBacklogTask } from './question-holds.spec-helpers';
import { renderQuestions } from '../../research/record';
import { askedQuestion } from '../../implement/split/questions';
import { storeRun } from '../../../testing/store-run.spec-helpers';

const QUESTION = 'Which store?';

/** The statements that read the documents table: other work of the database in the meantime is not the read under test. */
const documentReads = (counted: { text: string }[]) => counted.filter(({ text }) => text.includes('"documents"'));

async function setup() {
  const db = await repositoryDatabase();
  const runs = db.app.get(RunRepository);
  const documents = db.app.get(DocumentRepository);
  const { holds } = holdServices(db.app, db.clock);
  /** A waiting run at research with one open question. */
  const asking = async (key: string, parent?: { id: number }) => {
    const run = parent ? await runs.openSubtask(key, parent.id, 'task-1') : await runs.openWaiting(key, '/target');
    run.currentStep = 'research';
    await storeRun(runs, run);
    await documents.putDocument(run, 'questions', `- ${QUESTION}\n`);
    return (await runs.findRun(key)) ?? run;
  };
  return { db, runs, documents, holds, asking };
}

describe('QuestionHolds', () => {
  it('keeps the question of a backlog task run with the planner', async () => {
    const { db, holds, asking } = await setup();
    try {
      const run = await asking('going-1');
      await seedBacklogTask(db.app, 'going-1');
      expect(await holds.facts(run)).toMatchObject({ needsAnswers: false, asksPlanner: true });
      expect((await holds.held(run)).map((item) => item.id)).toEqual([QUESTION]);
    } finally {
      await db.close();
    }
  });

  it('keeps the question of a run below a backlog task run with the planner', async () => {
    const { db, holds, asking } = await setup();
    try {
      const epic = await asking('epic-1');
      await seedBacklogTask(db.app, 'epic-1');
      const subtask = await asking('sub-1', epic);
      expect(await holds.ofBacklog(subtask)).toBe(true);
      expect(await holds.facts(subtask)).toMatchObject({ needsAnswers: false, asksPlanner: true });
    } finally {
      await db.close();
    }
  });

  it('gives the question to the person with the planner line once the planner passed it on', async () => {
    const { db, holds, documents, asking } = await setup();
    try {
      const run = await asking('going-1');
      await seedBacklogTask(db.app, 'going-1');
      await documents.putDocument(
        run,
        ARTIFACTS.passedOn.kind,
        ARTIFACTS.passedOn.format([{ question: QUESTION, line: 'Only you can choose.', at: 'now' }]),
      );
      expect(await holds.facts(run)).toMatchObject({ needsAnswers: true, asksPlanner: false });
      const items = await holds.mark(
        run,
        [{ kind: 'question', id: QUESTION, label: QUESTION, answer: '' }],
        [...(await documents.listDocuments(run.id))],
      );
      expect(items).toEqual([
        {
          kind: 'question',
          id: QUESTION,
          label: QUESTION,
          answer: '',
          passedOn: 'Only you can choose.',
          parts: {
            decide: QUESTION,
            sides: [{ who: 'backlog planner', text: 'Only you can choose.' }],
            full: '',
            askedAt: '',
          },
        },
      ]);
    } finally {
      await db.close();
    }
  });

  it('gives what held gives for each of many runs in one statement, and sends none for no runs', async () => {
    const { db, holds, documents, asking } = await setup();
    try {
      const epic = await asking('epic-1');
      await seedBacklogTask(db.app, 'epic-1');
      const part = await asking('sub-1', epic);
      const passed = await asking('passed-1');
      await documents.putDocument(
        passed,
        ARTIFACTS.passedOn.kind,
        ARTIFACTS.passedOn.format([{ question: QUESTION, line: 'Only you can choose.', at: 'now' }]),
      );
      const runs = [epic, part, passed];
      const { result, counted } = await measureStatements(db.app.get(DataSource), () => holds.heldOf(runs));
      expect(documentReads(counted)).toHaveLength(1);
      expect([...result.keys()]).toEqual(runs.map((run) => run.id));
      expect(result.get(epic.id)?.map((item) => item.id)).toEqual([QUESTION]);
      expect(result.get(part.id)).toEqual([]);
      expect(result.get(passed.id)).toEqual([]);
      for (const run of [epic, part]) expect(result.get(run.id)).toEqual(await holds.held(run));
      const none = await measureStatements(db.app.get(DataSource), () => holds.heldOf([]));
      expect([none.result.size, documentReads(none.counted).length]).toEqual([0, 0]);
    } finally {
      await db.close();
    }
  });

  it('gives the question of a run outside a backlog to the person at once', async () => {
    const { db, holds, asking } = await setup();
    try {
      const run = await asking('alone-1');
      expect(await holds.ofBacklog(run)).toBe(false);
      expect(await holds.facts(run)).toMatchObject({ needsAnswers: true, asksPlanner: false });
      expect(await holds.held(run)).toEqual([]);
    } finally {
      await db.close();
    }
  });
});

describe('QuestionHolds of a part', () => {
  it('waits for the epic planner with a question that has an answer, and asks the backlog planner nothing', async () => {
    const { db, runs, documents, holds, asking } = await setup();
    try {
      const epic = await runs.openWaiting('epic-1', '/target');
      const part = await asking('sub-1', epic);
      await documents.putDocument(part, 'answers', `question: ${QUESTION}\nanswer: sqlite\n`);
      expect(await holds.ofBacklog(part)).toBe(false);
      expect(await holds.facts(part)).toEqual({
        needsAnswers: false,
        asksPlanner: true,
        epicPlanner: true,
        planners: ['epic'],
      });
      expect(await holds.held(part)).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it("names the backlog's planner for a question its record lists, and asks it nothing", async () => {
    const { db, runs, documents, holds, asking } = await setup();
    try {
      const epic = await runs.openWaiting('epic-2', '/target');
      const part = await asking('sub-2', epic);
      const record = [{ line: 'copy', questions: [QUESTION], holder: 'backlog' }];
      await documents.putDocument(part, 'question_record', JSON.stringify(record));
      expect(await holds.facts(part)).toMatchObject({ asksPlanner: true, planners: ['backlog'] });
      expect(await holds.held(part)).toEqual([]);
      expect((await holds.heldOf([part])).get(part.id)).toEqual([]);
    } finally {
      await db.close();
    }
  });
});

describe("QuestionHolds of a part's question that waits in its epic", () => {
  const ASKED = askedQuestion('task-1', QUESTION, '2026-01-01T00:00:00.000Z');

  /** An epic at implement that holds the question of its part, which has no question of its own. */
  async function epicAsked(passedOn: boolean, inBacklog: boolean) {
    const { db, runs, documents, holds } = await setup();
    const epic = await runs.openWaiting('epic-1', '/target');
    epic.currentStep = 'implement';
    epic.epicAt = '2026-01-01T00:00:00.000Z';
    await storeRun(runs, epic);
    await documents.putDocument(epic, 'subtask_questions', renderQuestions([ASKED.question]));
    await documents.putDocument(epic, 'question_parts', ARTIFACTS.questionParts.format([ASKED]));
    if (passedOn) {
      const line = { question: ASKED.question, line: 'Only you can choose.', at: 'now' };
      await documents.putDocument(epic, 'passed_on', ARTIFACTS.passedOn.format([line]));
    }
    if (inBacklog) await seedBacklogTask(db.app, 'epic-1');
    const part = await runs.openSubtask('sub-1', epic.id, 'task-1');
    return { db, holds, epic: (await runs.findRun('epic-1'))!, part };
  }

  const PART = 'subtask:task-1';

  it('gives the part asksPlanner while the planner holds its question, and the epic nothing', async () => {
    const { db, holds, epic } = await epicAsked(false, true);
    try {
      expect((await holds.partFacts(epic)).get(PART)).toEqual({
        needsAnswers: false,
        asksPlanner: true,
        epicPlanner: true,
        planners: ['backlog'],
      });
      expect(await holds.facts(epic)).toEqual({ needsAnswers: false, asksPlanner: false });
      expect((await holds.held(epic)).map((item) => item.id)).toEqual([ASKED.question]);
    } finally {
      await db.close();
    }
  });

  it('gives the part needsAnswers once the question is passed on, and the epic nothing', async () => {
    const { db, holds, epic } = await epicAsked(true, true);
    try {
      expect((await holds.partFacts(epic)).get(PART)).toEqual({
        needsAnswers: true,
        asksPlanner: false,
        epicPlanner: true,
      });
      expect(await holds.facts(epic)).toEqual({ needsAnswers: false, asksPlanner: false });
      expect(await holds.held(epic)).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('gives the part needsAnswers at once when no backlog started the epic', async () => {
    const { db, holds, epic } = await epicAsked(false, false);
    try {
      expect((await holds.partFacts(epic)).get(PART)).toMatchObject({ needsAnswers: true, asksPlanner: false });
    } finally {
      await db.close();
    }
  });

  it('reads the questions of every part of the epic in one statement', async () => {
    const { db, holds, epic } = await epicAsked(false, true);
    try {
      const { counted } = await measureStatements(db.app.get(DataSource), () => holds.partFacts(epic));
      expect(documentReads(counted)).toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it('reads the same one statement for three parts with a question each as for one', async () => {
    const { db, holds, epic } = await epicAsked(false, true);
    try {
      const runs = db.app.get(RunRepository);
      const documents = db.app.get(DocumentRepository);
      const asked = ['task-1', 'task-2', 'task-3'].map((id) =>
        askedQuestion(id, `${QUESTION} ${id}`, '2026-01-01T00:00:00.000Z'),
      );
      await runs.openSubtask('sub-2', epic.id, 'task-2');
      await runs.openSubtask('sub-3', epic.id, 'task-3');
      await documents.putDocument(epic, 'subtask_questions', renderQuestions(asked.map((one) => one.question)));
      await documents.putDocument(epic, 'question_parts', ARTIFACTS.questionParts.format(asked));
      const { counted, result } = await measureStatements(db.app.get(DataSource), () => holds.partFacts(epic));
      expect(documentReads(counted)).toHaveLength(1);
      expect([...result.keys()].sort()).toEqual(['subtask:task-1', 'subtask:task-2', 'subtask:task-3']);
    } finally {
      await db.close();
    }
  });
});

const OWN = 'implement';

describe('markHolders', () => {
  const open: FlowItem = { kind: 'question', id: QUESTION, label: QUESTION, answer: '' };
  const answered: FlowItem = { ...open, answer: 'sqlite' };
  const paste: FlowItem = { kind: 'paste', id: 'https://example.test/p', label: 'p', answer: '' };

  it('gives the planner the open question of a backlog run, and not an answered one or a paste', () => {
    expect(markHolders([open, answered, paste], [], true, false)).toEqual([
      { ...open, holder: 'backlog' },
      answered,
      paste,
    ]);
  });

  it('leaves every question with the person outside a backlog', () => {
    expect(markHolders([open], [], false, false)).toEqual([open]);
  });

  it('marks a passed-on question with the planner line instead of a holder', () => {
    const passed = ARTIFACTS.passedOn.format([{ question: QUESTION, line: 'You choose.', at: 'now' }]);
    const documents = [{ kind: ARTIFACTS.passedOn.kind, body: passed }] as DocumentEntity[];
    const [item] = markHolders([open], documents, true, false);
    expect(item.passedOn).toBe('You choose.');
    expect(item.holder).toBeUndefined();
    expect(item.parts?.sides).toEqual([{ who: 'backlog planner', text: 'You choose.' }]);
    expect(holdFacts([item], false, OWN)).toEqual({ needsAnswers: true, asksPlanner: false });
  });

  it('appends the planner line after the sides a question already has', () => {
    const passed = ARTIFACTS.passedOn.format([{ question: QUESTION, line: 'You choose.', at: 'now' }]);
    const documents = [{ kind: ARTIFACTS.passedOn.kind, body: passed }] as DocumentEntity[];
    const parts = { decide: 'd', sides: [{ who: 'run planner', text: 'no' }], full: '', askedAt: 't' };
    const [item] = markHolders([{ ...open, parts }], documents, true, false);
    expect(item.parts?.sides.map((side) => side.who)).toEqual(['run planner', 'backlog planner']);
  });

  it.each([true, false])(
    "gives the epic's planner every question of a part, answered or not (backlog %s)",
    (backlog) => {
      expect(markHolders([open, answered, paste], [], backlog, true)).toEqual([
        { ...open, holder: 'epic' },
        { ...answered, holder: 'epic' },
        paste,
      ]);
    },
  );

  describe("the holder of a part's question by its record", () => {
    const record = (entries: { line: string; questions: string[]; holder: 'backlog' | 'person' }[]) =>
      [{ kind: ARTIFACTS.questionRecord.kind, body: JSON.stringify(entries) }] as DocumentEntity[];
    const second: FlowItem = { ...open, id: 'Which port?', label: 'Which port?' };

    it("names the epic's planner for a question the record does not list, the backlog's for one it lists", () => {
      const documents = record([{ line: 'copy', questions: [QUESTION], holder: 'backlog' }]);
      expect(markHolders([open, second], documents, true, true)).toEqual([
        { ...open, holder: 'backlog' },
        { ...second, holder: 'epic' },
      ]);
    });

    it("names nobody for a question the record lists as the person's", () => {
      const documents = record([{ line: 'copy', questions: [QUESTION], holder: 'person' }]);
      expect(markHolders([open], documents, true, true)).toEqual([open]);
    });

    it('names only the holder of the questions still open after one is answered', () => {
      const documents = record([{ line: 'copy', questions: [QUESTION], holder: 'backlog' }]);
      const marked = markHolders([{ ...open, answer: 'sqlite' }, second], documents, true, true);
      expect(holdFacts(marked, true, OWN, readRecord(documents[0].body))).toMatchObject({ planners: ['epic'] });
    });

    it('names the holder of a record entry that lists no question, a picture', () => {
      const entries = [{ line: 'picture', questions: [], holder: 'backlog' as const }];
      expect(holdFacts([], true, OWN, entries)).toMatchObject({ planners: ['backlog'] });
    });

    it('names both planners while each holds a question', () => {
      const documents = record([{ line: 'copy', questions: [QUESTION], holder: 'backlog' }]);
      const marked = markHolders([open, second], documents, true, true);
      expect(holdFacts(marked, true, OWN).planners).toEqual(['epic', 'backlog']);
    });
  });

  it('keeps a passed-on question of a part with the person', () => {
    const passed = ARTIFACTS.passedOn.format([{ question: QUESTION, line: 'You choose.', at: 'now' }]);
    const documents = [{ kind: ARTIFACTS.passedOn.kind, body: passed }] as DocumentEntity[];
    const [item] = markHolders([open], documents, false, true);
    expect(item.holder).toBeUndefined();
    expect(holdFacts([item], true, OWN)).toEqual({ needsAnswers: true, asksPlanner: false, epicPlanner: true });
  });

  it('says a part with an answered held question asks its epic planner and never a person', () => {
    const held = markHolders([answered], [], false, true);
    expect(holdFacts(held, true, OWN)).toEqual({
      needsAnswers: false,
      asksPlanner: true,
      epicPlanner: true,
      planners: ['epic'],
    });
  });

  it('says what the marked items ask: the person for any item the planner does not hold', () => {
    expect(holdFacts([{ ...open, holder: 'backlog' }], false, OWN)).toEqual({
      needsAnswers: false,
      asksPlanner: true,
      planners: ['backlog'],
    });
    expect(holdFacts([{ ...open, holder: 'backlog' }, paste], false, OWN)).toEqual({
      needsAnswers: true,
      asksPlanner: true,
      planners: ['backlog'],
    });
    expect(holdFacts([], false, OWN)).toEqual({ needsAnswers: false, asksPlanner: false });
  });

  describe("a question of one of the run's own parts", () => {
    const parts = (asker: string) => ({ decide: QUESTION, sides: [], full: '', askedAt: 't', asker });
    const ofPart: FlowItem = { ...open, parts: parts('subtask:a') };

    it('gives the epic neither needsAnswers nor asksPlanner, though its planner is still asked', () => {
      const marked = markHolders([ofPart], [], true, false);
      expect(marked).toEqual([{ ...ofPart, holder: 'backlog' }]);
      expect(holdFacts(marked, false, OWN)).toEqual({ needsAnswers: false, asksPlanner: false });
      expect(holdFacts([ofPart], false, OWN)).toEqual({ needsAnswers: false, asksPlanner: false });
    });

    it("holds the part that asked: the epic's planner holds it, and the person once it is passed on", () => {
      const held = markHolders([ofPart], [], true, false);
      expect(holdFacts(held, true, 'subtask:a')).toEqual({
        needsAnswers: false,
        asksPlanner: true,
        epicPlanner: true,
        planners: ['backlog'],
      });
      const passed = [{ ...ofPart, passedOn: 'Only you can choose.' }];
      expect(holdFacts(passed, true, 'subtask:a')).toEqual({
        needsAnswers: true,
        asksPlanner: false,
        epicPlanner: true,
      });
    });

    it("keeps the epic's own question: it still needs the person", () => {
      const ownQuestion = { ...open, parts: parts('implement') };
      expect(holdFacts(markHolders([ownQuestion], [], false, false), false, OWN)).toEqual({
        needsAnswers: true,
        asksPlanner: false,
      });
    });
  });
});
