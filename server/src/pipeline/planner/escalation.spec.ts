import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import { DocumentRepository } from '../../history/documents/document.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { closeEscalation, escalateToPerson, escalationLine, isAsked, refusedEscalation } from './escalation';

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
    const entry = refusedEscalation([question], question, '2026-01-01T00:01:00.000Z');
    expect(entry).toEqual({
      key: 'escalate-ask-2',
      role: 'planner',
      kind: 'escalation',
      from: 'implement',
      text: 'Keep the cursor or the page number?',
      at: '2026-01-01T00:01:00.000Z',
      state: 'pending',
    });
  });

  it("adds the planner's earlier answer to the same question of the same step", () => {
    const entries = [
      question,
      ...answered('1', 'implement', question.text, 'Cursor, as in the brief.', '2026-01-01T00:00:10.000Z'),
    ];
    const entry = refusedEscalation(entries, question, '2026-01-01T00:01:00.000Z');
    expect(entry.text).toBe(
      "Keep the cursor or the page number?\n\nThe planner's earlier answer: Cursor, as in the brief.",
    );
  });

  it('uses no answer of another step or of another question', () => {
    const otherStep = answered('1', 'plan', question.text, 'Cursor.', '2026-01-01T00:00:10.000Z');
    const otherText = answered('3', 'implement', 'Which retry policy?', 'Three retries.', '2026-01-01T00:00:20.000Z');
    const entry = refusedEscalation([question, ...otherStep, ...otherText], question, '2026-01-01T00:01:00.000Z');
    expect(entry.text).toBe('Keep the cursor or the page number?');
  });

  it('uses the latest answer the planner gave to that question before', () => {
    const entries = [
      question,
      ...answered('1', 'implement', question.text, 'Cursor, as in the brief.', '2026-01-01T00:00:10.000Z'),
      ...answered('4', 'implement', question.text, 'Page, as the person said.', '2026-01-01T00:00:30.000Z'),
    ];
    const entry = refusedEscalation(entries, question, '2026-01-01T00:01:00.000Z');
    expect(entry.text).toContain("The planner's earlier answer: Page, as the person said.");
  });
});
