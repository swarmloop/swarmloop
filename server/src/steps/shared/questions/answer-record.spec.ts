import { DocumentRepository } from '../../../history/documents/document.repository';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { RunRepository } from '../../../history/runs/run.repository';
import { ARTIFACTS } from '../../contract/artifacts';
import { askRecord, closeQuestions, recordAnswers, type GivenAnswer } from './answer-record';
import { answered } from './answers';
import { readAnsweredQuestions, type AnsweredQuestion } from './question-parts';

const T0 = '2026-12-20T10:00:00.000Z';
const T1 = '2026-12-20T11:00:00.000Z';

function entry(asker: string, decide: string, answer: string, extra: Partial<AnsweredQuestion> = {}): AnsweredQuestion {
  return { asker, decide, answer, at: T0, ...extra };
}

function given(line: string, answer: string, asker = 'plan'): GivenAnswer {
  return { line, asker, decide: line, answer, at: T1 };
}

describe('recordAnswers', () => {
  it('sets the given lines, keeps the earlier answers and replaces the entry of the same asker and decision', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('RUN-1', '/target');
      const documents = db.app.get(DocumentRepository);
      await documents.putDocument(run, 'answers', 'question: Which font?\nanswer: Plex\n');
      const research = entry('research', 'Which db?', 'pg');
      await documents.putDocument(
        run,
        'answered_questions',
        ARTIFACTS.answeredQuestions.format([entry('plan', 'Which font?', 'Plex'), research]),
      );

      await recordAnswers(documents, run, [
        given('Which font?', 'The planner decided: Mono'),
        given('Which color?', 'green'),
      ]);

      expect([...answered((await documents.latestBody('RUN-1', 'answers')) ?? '')]).toEqual([
        ['Which font?', 'The planner decided: Mono'],
        ['Which color?', 'green'],
      ]);
      expect(readAnsweredQuestions((await documents.latestBody('RUN-1', 'answered_questions')) ?? '')).toEqual([
        research,
        { asker: 'plan', decide: 'Which font?', answer: 'The planner decided: Mono', at: T1 },
        { asker: 'plan', decide: 'Which color?', answer: 'green', at: T1 },
      ]);
    } finally {
      await db.close();
    }
  });

  it("keeps a person's answer to a question when a planner decides the same question", async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('RUN-1', '/target');
      const documents = db.app.get(DocumentRepository);
      await recordAnswers(documents, run, [given('Which font?', 'The person answered: Plex')]);

      await recordAnswers(documents, run, [given('Which font?', 'The planner decided: Plex, as the person said')]);

      expect([...answered((await documents.latestBody('RUN-1', 'answers')) ?? '')]).toEqual([
        ['Which font?', 'The planner decided: Plex, as the person said'],
      ]);
      expect(readAnsweredQuestions((await documents.latestBody('RUN-1', 'answered_questions')) ?? '')).toEqual([
        { asker: 'plan', decide: 'Which font?', answer: 'The person answered: Plex', at: T1 },
      ]);
    } finally {
      await db.close();
    }
  });

  it('keeps an entry of the same words over other images beside the new one', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('RUN-1', '/target');
      const documents = db.app.get(DocumentRepository);
      const shown = entry('plan', 'Which one?', 'first', { images: 'a.png' });
      await documents.putDocument(run, 'answered_questions', ARTIFACTS.answeredQuestions.format([shown]));

      await recordAnswers(documents, run, [given('Which one?', 'second')]);

      expect(readAnsweredQuestions((await documents.latestBody('RUN-1', 'answered_questions')) ?? '')).toEqual([
        shown,
        { asker: 'plan', decide: 'Which one?', answer: 'second', at: T1 },
      ]);
    } finally {
      await db.close();
    }
  });

  it('writes nothing for an empty list', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('RUN-1', '/target');
      const documents = db.app.get(DocumentRepository);

      await recordAnswers(documents, run, []);

      expect(await documents.latestBody('RUN-1', 'answers')).toBeNull();
      expect(await documents.latestBody('RUN-1', 'answered_questions')).toBeNull();
    } finally {
      await db.close();
    }
  });
});

describe('closeQuestions', () => {
  it('sets the closed lines to the reason, keeps earlier answers and writes no answered_questions', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('RUN-1', '/target');
      const documents = db.app.get(DocumentRepository);
      await documents.putDocument(run, 'answers', 'question: Which font?\nanswer: Plex\n');

      await closeQuestions(documents, run, ['Which color?'], 'The run was skipped');

      expect([...answered((await documents.latestBody('RUN-1', 'answers')) ?? '')]).toEqual([
        ['Which font?', 'Plex'],
        ['Which color?', 'The run was skipped'],
      ]);
      expect(await documents.latestBody('RUN-1', 'answered_questions')).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('writes nothing for no line', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('RUN-1', '/target');
      const documents = db.app.get(DocumentRepository);

      await closeQuestions(documents, run, [], 'The run was skipped');

      expect(await documents.latestBody('RUN-1', 'answers')).toBeNull();
    } finally {
      await db.close();
    }
  });
});

describe('askRecord', () => {
  it("gives a subtask its own entries and the parent's entries under its asker only", async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const documents = db.app.get(DocumentRepository);
      const parent = await runs.openWaiting('EPIC-1', '/target');
      const subtask = await runs.openSubtask('EPIC-1-a2', parent.id, 'a2');
      const own = entry('implement', 'Own question?', 'own');
      const mine = entry('subtask:a2', 'Part question?', 'mine');
      await documents.putDocument(subtask, 'answered_questions', ARTIFACTS.answeredQuestions.format([own]));
      await documents.putDocument(
        parent,
        'answered_questions',
        ARTIFACTS.answeredQuestions.format([
          mine,
          entry('subtask:b1', 'Other part?', 'theirs'),
          entry('plan', 'Plan question?', 'plan'),
        ]),
      );

      expect(await askRecord(documents, subtask, parent)).toEqual([own, mine]);
    } finally {
      await db.close();
    }
  });

  it('gives a top run its own entries only', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('RUN-1', '/target');
      const documents = db.app.get(DocumentRepository);
      const own = entry('plan', 'Which font?', 'Plex');
      await documents.putDocument(run, 'answered_questions', ARTIFACTS.answeredQuestions.format([own]));

      expect(await askRecord(documents, run, null)).toEqual([own]);
    } finally {
      await db.close();
    }
  });
});

describe('two answers at the same moment', () => {
  it('both stay in the answers document and the record (R50)', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('RUN-1', '/target');
      const documents = db.app.get(DocumentRepository);

      await Promise.all([
        recordAnswers(documents, run, [given('Which font?', 'Plex')]),
        recordAnswers(documents, run, [given('Which color?', 'green')]),
      ]);

      expect([...answered((await documents.latestBody('RUN-1', 'answers')) ?? '').keys()].sort()).toEqual([
        'Which color?',
        'Which font?',
      ]);
      expect(
        readAnsweredQuestions((await documents.latestBody('RUN-1', 'answered_questions')) ?? '')
          .map((e) => e.decide)
          .sort(),
      ).toEqual(['Which color?', 'Which font?']);
    } finally {
      await db.close();
    }
  });
});
