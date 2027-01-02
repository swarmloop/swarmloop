import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import { DocumentRepository } from '../../history/documents/document.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { REASON } from '../../contract/states/run-state';
import { storedState } from '../../history/run-state';
import { recordAnswers } from '../../steps/shared/questions/answer-record';
import { changeCopies, markPassed } from '../../steps/shared/questions/epic-copies';
import { askerOf } from '../../steps/shared/questions/question-parts';
import type { QuestionHolds } from '../../steps/shared/questions/question-holds';
import {
  closeEscalation,
  escalateToPerson,
  escalationLine,
  isAsked,
  refusedEscalation,
  releaseAsked,
  releaseAsking,
} from './escalation';

describe('an escalated question for the person', () => {
  const escalation: PlanChatEntry = {
    key: 'escalate-ask-1',
    role: 'planner',
    kind: 'escalation',
    from: 'code-review-quality',
    text: 'Which pagination do you want?\nCursor or page?',
    at: '2026-01-01T00:00:00.000Z',
    state: 'pending',
  };

  it('is one line with the step in words and the time it was asked', () => {
    expect(escalationLine(escalation)).toBe(
      'code review quality asks: Which pagination do you want? Cursor or page? (asked 2026-01-01T00:00:00.000Z)',
    );
  });

  it('is written once with its parts next to the open lines, and closes only when taken out', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('PROJ-1', '/target');
      const documents = db.app.get(DocumentRepository);
      await documents.putDocument(run, 'questions', '- Another open line\n');
      const line = escalationLine(escalation);

      await escalateToPerson(documents, run, escalation);
      await escalateToPerson(documents, run, escalation);

      expect(await documents.latestBody('PROJ-1', 'questions')).toBe(`- Another open line\n- ${line}\n`);
      const stored = JSON.parse((await documents.latestBody('PROJ-1', 'question_parts')) ?? '[]');
      expect(stored).toEqual([
        {
          question: line,
          parts: {
            decide: escalation.text,
            sides: [{ who: 'planner', text: 'The planner gave no answer.' }],
            full: '',
            askedAt: escalation.at,
            asker: 'code-review-quality',
            entry: 'escalate-ask-1',
          },
        },
      ]);

      await closeEscalation(documents, run, escalation);

      expect(await documents.latestBody('PROJ-1', 'questions')).toBe('- Another open line\n');
      expect(JSON.parse((await documents.latestBody('PROJ-1', 'question_parts')) ?? '[]')).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('stores the event of an ask in the parts, and leaves the key out of a question with none', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('PROJ-1', '/target');
      const documents = db.app.get(DocumentRepository);
      await escalateToPerson(documents, run, escalation, 'person', null, 'visit-1');
      const [asked] = JSON.parse((await documents.latestBody('PROJ-1', 'question_parts')) ?? '[]');
      expect(asked.parts).toMatchObject({ approval: 'person', ask: 'visit-1' });
      await closeEscalation(documents, run, escalation);
      await escalateToPerson(documents, run, escalation, 'person');
      const [plain] = JSON.parse((await documents.latestBody('PROJ-1', 'question_parts')) ?? '[]');
      expect(plain.parts).not.toHaveProperty('ask');
    } finally {
      await db.close();
    }
  });

  it('does not put a question again that the person answered before, and returns the stored answer', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('PROJ-1', '/target');
      const documents = db.app.get(DocumentRepository);
      const record = [
        { asker: 'code-review-quality', decide: escalation.text.trim(), answer: 'Cursor', at: escalation.at },
      ];
      await documents.putDocument(run, 'answered_questions', JSON.stringify(record));

      expect(await escalateToPerson(documents, run, escalation)).toEqual({ kind: 'answered', answer: 'Cursor' });

      expect(await documents.latestBody('PROJ-1', 'questions')).toBeNull();
      expect(await isAsked(documents, run, escalation)).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('keeps the stored parts of the review and part questions that other documents hold', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('PROJ-1', '/target');
      const documents = db.app.get(DocumentRepository);
      const review = {
        question: 'A review line',
        parts: { decide: 'Review?', sides: [], full: '', askedAt: 'at', asker: 'reviewer' },
      };
      await documents.putDocument(run, 'review_questions', '- A review line\n');
      await documents.putDocument(run, 'question_parts', JSON.stringify([review]));

      await escalateToPerson(documents, run, escalation);

      const stored = JSON.parse((await documents.latestBody('PROJ-1', 'question_parts')) ?? '[]');
      expect(stored.map((item: { question: string }) => item.question)).toEqual([
        'A review line',
        escalationLine(escalation),
      ]);
    } finally {
      await db.close();
    }
  });

  it('says whether the question is among the open ones', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('PROJ-1', '/target');
      const documents = db.app.get(DocumentRepository);
      expect(await isAsked(documents, run, escalation)).toBe(false);
      await escalateToPerson(documents, run, escalation);
      expect(await isAsked(documents, run, escalation)).toBe(true);
      await closeEscalation(documents, run, escalation);
      expect(await isAsked(documents, run, escalation)).toBe(false);
    } finally {
      await db.close();
    }
  });
});

describe('the escalation of a question the door refused', () => {
  const question: PlanChatEntry = {
    key: 'ask-2',
    role: 'planner',
    kind: 'question',
    from: 'implement',
    text: 'Keep the cursor or the page number?',
    at: '2026-01-01T00:00:05.000Z',
    state: 'pending',
  };
  /** A question of `from` already answered by the planner: its taken question and the answer the planner gave it. */
  const answered = (key: string, from: string, text: string, answer: string, at: string): PlanChatEntry[] => [
    { ...question, key: `ask-${key}`, from, text, state: 'taken' },
    { key: `answer-ask-${key}`, role: 'planner', kind: 'answer', from, text: answer, at, state: 'taken' },
  ];

  it('is the question alone, pending for the person, keyed by the question and from the asking step', () => {
    const { escalation, earlierAnswer } = refusedEscalation([question], question, '2026-01-01T00:01:00.000Z');
    expect(escalation).toEqual({
      key: 'escalate-ask-2',
      role: 'planner',
      kind: 'escalation',
      from: 'implement',
      text: 'Keep the cursor or the page number?',
      at: '2026-01-01T00:01:00.000Z',
      state: 'pending',
    });
    expect(earlierAnswer).toBeNull();
  });

  it("hands on the planner's earlier answer to the same question of the same step, apart from the question", () => {
    const entries = [
      question,
      ...answered('1', 'implement', question.text, 'Cursor, as in the brief.', '2026-01-01T00:00:10.000Z'),
    ];
    const { escalation, earlierAnswer } = refusedEscalation(entries, question, '2026-01-01T00:01:00.000Z');
    expect(escalation.text).toBe('Keep the cursor or the page number?');
    expect(earlierAnswer).toBe('Cursor, as in the brief.');
  });

  it('uses no answer of another step or of another question', () => {
    const otherStep = answered('1', 'plan', question.text, 'Cursor.', '2026-01-01T00:00:10.000Z');
    const otherText = answered('3', 'implement', 'Which retry policy?', 'Three retries.', '2026-01-01T00:00:20.000Z');
    const { escalation, earlierAnswer } = refusedEscalation(
      [question, ...otherStep, ...otherText],
      question,
      '2026-01-01T00:01:00.000Z',
    );
    expect(escalation.text).toBe('Keep the cursor or the page number?');
    expect(earlierAnswer).toBeNull();
  });

  it('uses the latest answer the planner gave to that question before', () => {
    const entries = [
      question,
      ...answered('1', 'implement', question.text, 'Cursor, as in the brief.', '2026-01-01T00:00:10.000Z'),
      ...answered('4', 'implement', question.text, 'Page, as the person said.', '2026-01-01T00:00:30.000Z'),
    ];
    const { escalation, earlierAnswer } = refusedEscalation(entries, question, '2026-01-01T00:01:00.000Z');
    expect(escalation.text).toBe('Keep the cursor or the page number?');
    expect(earlierAnswer).toBe('Page, as the person said.');
  });

  it("puts the question alone as the decision, with the planner's earlier answer as its side", async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('PROJ-1', '/target');
      const documents = db.app.get(DocumentRepository);
      const entries = [
        question,
        ...answered('1', 'implement', question.text, 'Cursor, as in the brief.', '2026-01-01T00:00:10.000Z'),
      ];
      const { escalation, earlierAnswer } = refusedEscalation(entries, question, '2026-01-01T00:01:00.000Z');

      await escalateToPerson(documents, run, escalation, undefined, earlierAnswer);

      const stored = JSON.parse((await documents.latestBody('PROJ-1', 'question_parts')) ?? '[]');
      expect(stored[0].parts.decide).toBe('Keep the cursor or the page number?');
      expect(stored[0].parts.sides).toEqual([{ who: 'planner', text: 'Cursor, as in the brief.' }]);
    } finally {
      await db.close();
    }
  });

  it('gives back the answer of a person to the question whatever the planner earlier answer is', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('PROJ-1', '/target');
      const documents = db.app.get(DocumentRepository);
      const record = [{ asker: 'implement', decide: question.text, answer: 'Cursor', at: '2026-01-01T00:00:30.000Z' }];
      await documents.putDocument(run, 'answered_questions', JSON.stringify(record));

      for (const planner of ['Cursor, as in the brief.', 'Page, as the person said.']) {
        const entries = [question, ...answered('1', 'implement', question.text, planner, '2026-01-01T00:00:10.000Z')];
        const { escalation, earlierAnswer } = refusedEscalation(entries, question, '2026-01-01T00:01:00.000Z');
        expect(await escalateToPerson(documents, run, escalation, undefined, earlierAnswer)).toEqual({
          kind: 'answered',
          answer: 'Cursor',
        });
      }

      expect(await documents.latestBody('PROJ-1', 'questions')).toBeNull();
      expect(await documents.latestBody('PROJ-1', 'question_parts')).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('gives back the answer of a person after the planner read it and the question is refused again', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('PROJ-1', '/target');
      const documents = db.app.get(DocumentRepository);
      const at = '2026-01-01T00:00:30.000Z';
      const line = { line: question.text, asker: 'implement', decide: question.text, at };
      await recordAnswers(documents, run, [{ ...line, answer: 'The person answered: Cursor' }]);
      await recordAnswers(documents, run, [{ ...line, answer: 'The planner decided: Cursor, as the person said.' }]);
      const entries = [
        question,
        ...answered('1', 'implement', question.text, 'Cursor, as the person said.', '2026-01-01T00:00:40.000Z'),
      ];
      const { escalation, earlierAnswer } = refusedEscalation(entries, question, '2026-01-01T00:01:00.000Z');

      expect(await escalateToPerson(documents, run, escalation, undefined, earlierAnswer)).toEqual({
        kind: 'answered',
        answer: 'The person answered: Cursor',
      });
      expect(await documents.latestBody('PROJ-1', 'questions')).toBeNull();
    } finally {
      await db.close();
    }
  });

  it("does not give back the planner's own earlier answer as the answer of a person", async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('PROJ-1', '/target');
      const documents = db.app.get(DocumentRepository);
      const record = [
        {
          asker: 'implement',
          decide: question.text,
          answer: 'The planner decided: Cursor, as in the brief.',
          at: '2026-01-01T00:00:30.000Z',
        },
      ];
      await documents.putDocument(run, 'answered_questions', JSON.stringify(record));
      const entries = [
        question,
        ...answered('1', 'implement', question.text, 'Cursor, as in the brief.', '2026-01-01T00:00:10.000Z'),
      ];
      const { escalation, earlierAnswer } = refusedEscalation(entries, question, '2026-01-01T00:01:00.000Z');

      const put = await escalateToPerson(documents, run, escalation, undefined, earlierAnswer);

      expect(put.kind).toBe('asked');
      expect(await documents.latestBody('PROJ-1', 'questions')).toContain(question.text);
    } finally {
      await db.close();
    }
  });
});

describe('releasing the run that waits for an escalated question', () => {
  it("keeps a part waiting for the epic's planner when its questions are held there", async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const parent = await runs.openWaiting('PROJ-1', '/target');
      const part = await runs.openSubtask('PROJ-1-t1', parent.id, 't1');
      const holds = {
        facts: () => Promise.resolve({ needsAnswers: false, asksPlanner: true, epicPlanner: true }),
        partFacts: () => Promise.resolve(new Map()),
      } as unknown as QuestionHolds;

      await releaseAsked(runs, holds, part.key);

      const state = storedState((await runs.findRun(part.key))!);
      expect(state?.reason?.code).toBe(REASON.asksPlanner);
      expect(state?.reason?.message).toBe("waiting for the epic's planner");
    } finally {
      await db.close();
    }
  });

  it("keeps a part waiting for the epic's planner, and never the epic, when its documents show nothing", async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const parent = await runs.openWaiting('PROJ-1', '/target');
      const part = await runs.openSubtask('PROJ-1-t1', parent.id, 't1');
      const nothing = {
        facts: () => Promise.resolve({ needsAnswers: false, asksPlanner: false }),
        partFacts: () => Promise.resolve(new Map()),
      } as unknown as QuestionHolds;

      await releaseAsked(runs, nothing, part.key);

      expect(storedState((await runs.findRun(part.key))!).reason?.code).toBe(REASON.asksPlanner);
    } finally {
      await db.close();
    }
  });
});

describe('releasing the parts whose holder moved', () => {
  async function partAt(words: string) {
    const db = await repositoryDatabase();
    const runs = db.app.get(RunRepository);
    const parent = await runs.openWaiting('PROJ-1', '/target');
    const part = await runs.openSubtask('PROJ-1-t1', parent.id, 't1');
    await runs.release(part, {
      status: 'waiting',
      reason: { code: REASON.asksPlanner, message: words },
    });
    const stored = async () => (await runs.findRun(part.key))!;
    const holds = (planners: ('epic' | 'backlog')[]) =>
      ({
        partFacts: () =>
          Promise.resolve(
            new Map([[askerOf(part, part.currentStep), { needsAnswers: false, asksPlanner: true, planners }]]),
          ),
      }) as unknown as QuestionHolds;
    return { db, runs, parent, part, stored, holds };
  }

  it('rewrites the words when the backlog planner holds the question, keeping the code and the time it began', async () => {
    const { db, runs, parent, part, stored, holds } = await partAt("waiting for the epic's planner");
    try {
      const before = await stored();
      await releaseAsking(runs, holds(['backlog']), parent, [await stored()]);
      const after = await stored();
      expect(storedState(after).reason?.message).toBe('waiting for the backlog planner');
      expect(storedState(after).reason?.code).toBe(REASON.asksPlanner);
      expect(storedState(after).reason?.since).toBe(storedState(before).reason?.since);
      expect(after.revision).toBeGreaterThan(before.revision);
      expect(part.key).toBe(after.key);
    } finally {
      await db.close();
    }
  });

  it('writes nothing while the same planner holds the question, an ask form included', async () => {
    const { db, runs, parent, stored, holds } = await partAt('plan asks the planner of the parent: which format?');
    try {
      const before = await stored();
      await releaseAsking(runs, holds(['epic']), parent, [before]);
      const after = await stored();
      expect(after.revision).toBe(before.revision);
      expect(storedState(after).reason?.message).toBe('plan asks the planner of the parent: which format?');
    } finally {
      await db.close();
    }
  });

  it('leaves a wait for the code host as it was', async () => {
    const { db, runs, parent, part, stored, holds } = await partAt("waiting for the epic's planner");
    try {
      await runs.release(part, { status: 'waiting', reason: { code: 'HOST_UNAVAILABLE', message: 'down' } });
      const before = await stored();
      await releaseAsking(runs, holds(['backlog']), parent, [before]);
      expect((await stored()).revision).toBe(before.revision);
    } finally {
      await db.close();
    }
  });

  it('keeps the wait, its words and its time when the facts ask for nothing, as for a copy answered and not handed down', async () => {
    const { db, runs, parent, stored } = await partAt('waiting for the backlog planner');
    try {
      const before = await stored();
      const none = {
        partFacts: () =>
          Promise.resolve(
            new Map([[askerOf(before, before.currentStep), { needsAnswers: false, asksPlanner: false }]]),
          ),
      } as unknown as QuestionHolds;
      await releaseAsking(runs, none, parent, [before]);
      const after = await stored();
      expect(after.revision).toBe(before.revision);
      expect(storedState(after).reason).toEqual(storedState(before).reason);
    } finally {
      await db.close();
    }
  });

  it('leaves the planner wait of a part as it was when a record entry is written, passed on and dropped', async () => {
    const { db, parent, part, stored } = await partAt('waiting for the backlog planner');
    try {
      const documents = db.app.get(DocumentRepository);
      const before = storedState(await stored()).reason;
      const ask = {
        question: 'copy',
        parts: { decide: 'q', sides: [], full: '', askedAt: 't', asker: askerOf(part, part.currentStep) },
      };
      await changeCopies(documents, parent, {
        put: [{ line: 'copy', parts: ask, sent: { part, questions: ['q'], holder: 'backlog' } }],
      });
      await markPassed(documents, parent, ['copy'], [part]);
      await changeCopies(documents, parent, { drop: { lines: ['copy'], parts: [part] } });
      expect(storedState(await stored()).reason).toEqual(before);
    } finally {
      await db.close();
    }
  });
});
