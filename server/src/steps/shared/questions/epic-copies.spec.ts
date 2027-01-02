import { DataSource } from 'typeorm';
import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { storedState } from '../../../history/run-state';
import { RunRepository } from '../../../history/runs/run.repository';
import { renderQuestions } from '../../research/record';
import { renderAnswers, openQuestions } from './answers';
import { askedUp, changeCopies, markPassed, settleCopies, settlePart } from './epic-copies';
import { escalationLine } from './escalation-line';
import { readStoredQuestions, type StoredQuestion } from './question-parts';
import { questionFor } from '../../implement/split/questions';

const AT = '2026-01-01T00:00:00.000Z';
const line = (task: string, question: string) => questionFor(task, question, AT);
const copy = (task: string, question: string): StoredQuestion => ({
  question: line(task, question),
  parts: { decide: question, sides: [], full: '', askedAt: AT, asker: `subtask:${task}` },
});
const escalation = (key: string): PlanChatEntry => ({
  key,
  role: 'planner',
  kind: 'escalation',
  from: 'implement',
  text: `text of ${key}`,
  at: AT,
  state: 'pending',
});

async function world() {
  const db = await repositoryDatabase();
  const runs = db.app.get(RunRepository);
  const documents = db.app.get(DocumentRepository);
  const chat = db.app.get(PlanChatStore);
  const epic = await runs.openWaiting('epic-1', '/target');
  const part = async (task: string): Promise<RunEntity> =>
    runs.openSubtask(`epic-1-${task}`, epic.id, task, epic.startedBy, epic.agents);
  const lines = async () => openQuestions((await documents.latestBody('epic-1', 'subtask_questions')) ?? '', []);
  const parts = async () => readStoredQuestions((await documents.latestBody('epic-1', 'question_parts')) ?? '');
  const record = async (run: RunEntity) =>
    JSON.parse((await documents.latestBody(run.key, 'question_record')) ?? 'null');
  return { db, runs, documents, chat, epic, part, lines, parts, record };
}

/** A part `b` that asked three review questions and sent a copy up that stands for the asks `ids`. */
const sendUp = async (w: Awaited<ReturnType<typeof world>>, ids: string[]) => {
  const b = { ...(await w.part('b')), currentStep: 'code-review' };
  const ask = copy('b', 'review?');
  await w.documents.putDocument(b, 'review_questions', renderQuestions(['a?', 'b?', 'c?']));
  await changeCopies(w.documents, w.epic, {
    put: [{ line: ask.question, parts: ask, sent: { part: b, questions: ids, holder: 'backlog' } }],
  });
  return { b, ask, line: ask.question };
};

describe('changeCopies', () => {
  it('keeps a line another writer added and the parts of a question that is no copy when it drops an answered line', async () => {
    const { db, documents, epic, part, lines, parts } = await world();
    try {
      const b = await part('b');
      const [answered, other] = [copy('b', 'first?'), copy('c', 'second?')];
      await changeCopies(documents, epic, { put: [{ line: answered.question, parts: answered }] });
      await documents.putDocument(epic, 'question_parts', JSON.stringify([...(await parts()), copy('epic', 'own?')]));
      await changeCopies(documents, epic, { put: [{ line: other.question, parts: other }] });

      await changeCopies(documents, epic, { drop: { lines: [answered.question], parts: [b] } });

      expect(await lines()).toEqual([other.question]);
      expect((await parts()).map((item) => item.question)).toEqual([line('epic', 'own?'), other.question]);
    } finally {
      await db.close();
    }
  });

  it('keeps both copies when two are put together', async () => {
    const { db, documents, epic, lines, parts } = await world();
    try {
      const [one, two] = [copy('b', 'first?'), copy('c', 'second?')];
      await Promise.all([
        changeCopies(documents, epic, { put: [{ line: one.question, parts: one }] }),
        changeCopies(documents, epic, { put: [{ line: two.question, parts: two }] }),
      ]);

      expect(await lines()).toEqual([one.question, two.question]);
      expect((await parts()).length).toBe(2);
    } finally {
      await db.close();
    }
  });

  it('records what the part sent up, replaces the entry of the same line and removes it with the drop', async () => {
    const { db, documents, epic, part, record } = await world();
    try {
      const b = await part('b');
      const ask = copy('b', 'first?');
      const sent = (questions: string[]) => ({ part: b, questions, holder: 'backlog' as const });
      await changeCopies(documents, epic, { put: [{ line: ask.question, parts: ask, sent: sent(['a?']) }] });
      await changeCopies(documents, epic, { put: [{ line: ask.question, parts: ask, sent: sent([]) }] });
      expect(await record(b)).toEqual([{ line: ask.question, questions: [], holder: 'backlog' }]);

      const other = copy('b', 'second?');
      await changeCopies(documents, epic, {
        put: [{ line: other.question, parts: other, sent: { part: b, questions: ['x?'], holder: 'backlog' } }],
      });
      await markPassed(documents, epic, [ask.question], [b]);
      expect(await record(b)).toEqual([
        { line: ask.question, questions: [], holder: 'person' },
        { line: other.question, questions: ['x?'], holder: 'backlog' },
      ]);
      await changeCopies(documents, epic, { drop: { lines: [other.question], parts: [b] } });

      await changeCopies(documents, epic, { drop: { lines: [ask.question], parts: [b] } });
      expect(await record(b)).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('stores the contract it is given before it drops a line', async () => {
    const { db, documents, epic, part, lines } = await world();
    try {
      const b = await part('b');
      const ask = copy('b', 'first?');
      await changeCopies(documents, epic, { put: [{ line: ask.question, parts: ask }] });

      await changeCopies(documents, epic, {
        contract: 'decisions:\n- b: yes\n',
        drop: { lines: [ask.question], parts: [b] },
      });

      expect(await documents.latestBody('epic-1', 'contract')).toBe('decisions:\n- b: yes\n');
      expect(await lines()).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('never creates a record when it only drops', async () => {
    const { db, documents, epic, part, record } = await world();
    try {
      const b = await part('b');
      const ask = copy('b', 'first?');
      await changeCopies(documents, epic, { put: [{ line: ask.question, parts: ask }] });
      await changeCopies(documents, epic, { drop: { lines: [ask.question], parts: [b] } });

      expect(await record(b)).toBeNull();
    } finally {
      await db.close();
    }
  });
});

describe('settleCopies', () => {
  it('keeps a copy of three questions until the third closes, then drops the line, its parts and the entry', async () => {
    const w = await world();
    try {
      const { b, ask } = await sendUp(w, ['a?', 'b?', 'c?']);
      await w.documents.putDocument(
        b,
        'answers',
        renderAnswers([
          ['a?', 'yes'],
          ['b?', 'yes'],
        ]),
      );
      await settleCopies(w.documents, w.chat, w.epic, b);
      expect(await w.lines()).toEqual([ask.question]);

      await w.documents.putDocument(
        b,
        'answers',
        renderAnswers([
          ['a?', 'yes'],
          ['b?', 'yes'],
          ['c?', 'yes'],
        ]),
      );
      await settleCopies(w.documents, w.chat, w.epic, b);

      expect(await w.lines()).toEqual([]);
      expect(await w.parts()).toEqual([]);
      expect(await w.record(b)).toEqual([]);
    } finally {
      await w.db.close();
    }
  });

  it('keeps the copy and its record entry of a stopped part while two of its three questions are open', async () => {
    const w = await world();
    try {
      const { b: waiting, ask } = await sendUp(w, ['a?', 'b?', 'c?']);
      const b = { ...waiting, status: 'stopped' };
      await w.documents.putDocument(b, 'answers', renderAnswers([['a?', 'yes']]));

      await settleCopies(w.documents, w.chat, w.epic, b);

      expect(await w.lines()).toEqual([ask.question]);
      expect(await w.record(b)).toEqual([{ line: ask.question, questions: ['a?', 'b?', 'c?'], holder: 'backlog' }]);
    } finally {
      await w.db.close();
    }
  });

  it('closes a copy of a chat escalation when the person answered its question on the part page', async () => {
    const w = await world();
    try {
      const { b } = await sendUp(w, ['escalate-x']);
      await w.chat.appendEntry(b.key, escalation('escalate-x'));
      await w.documents.putDocument(b, 'answers', renderAnswers([[escalationLine(escalation('escalate-x')), 'yes']]));

      await settleCopies(w.documents, w.chat, w.epic, b);

      expect(await w.lines()).toEqual([]);
    } finally {
      await w.db.close();
    }
  });

  it('closes a copy of a chat escalation when the chat no longer lists it', async () => {
    const w = await world();
    try {
      const { b } = await sendUp(w, ['escalate-x']);
      await w.chat.appendEntry(b.key, escalation('escalate-x'));
      await settleCopies(w.documents, w.chat, w.epic, b);
      expect(await w.lines()).toHaveLength(1);

      await w.chat.markTaken(b.key, ['escalate-x']);
      await settleCopies(w.documents, w.chat, w.epic, b);

      expect(await w.lines()).toEqual([]);
    } finally {
      await w.db.close();
    }
  });

  it('keeps a copy that lists no question', async () => {
    const w = await world();
    try {
      const { b } = await sendUp(w, []);
      await settleCopies(w.documents, w.chat, w.epic, b);

      expect(await w.lines()).toHaveLength(1);
    } finally {
      await w.db.close();
    }
  });

  it('keeps the wait of an epic that waits on a question of its own when a copy is dropped', async () => {
    const w = await world();
    try {
      await w.documents.putDocument(w.epic, 'questions', '- own?\n');
      const before = storedState((await w.runs.findRun('epic-1'))!);
      const { b } = await sendUp(w, ['a?']);
      await w.documents.putDocument(b, 'answers', renderAnswers([['a?', 'yes']]));
      await settleCopies(w.documents, w.chat, w.epic, b);

      expect(await w.lines()).toEqual([]);
      expect(storedState((await w.runs.findRun('epic-1'))!)).toEqual(before);
    } finally {
      await w.db.close();
    }
  });
});

describe('settlePart', () => {
  it("drops the copy of a part's last closed question through the part's epic, and leaves a line the epic answered to the pass", async () => {
    const w = await world();
    try {
      const { b, line } = await sendUp(w, ['a?']);
      await w.documents.putDocument(b, 'answers', renderAnswers([['a?', 'yes']]));
      await w.documents.putDocument(w.epic, 'answers', renderAnswers([[line, 'The person answered: yes']]));

      await settlePart(w.runs, w.documents, w.chat, b);
      expect(await w.lines()).toEqual([line]);

      await w.documents.putDocument(w.epic, 'answers', '');
      await settlePart(w.runs, w.documents, w.chat, b);
      expect(await w.lines()).toEqual([]);
    } finally {
      await w.db.close();
    }
  });

  it('does not read the epic of a part that recorded nothing', async () => {
    const w = await world();
    try {
      const b = await w.part('b');
      const find = jest.spyOn(w.runs, 'findById');

      await settlePart(w.runs, w.documents, w.chat, b);

      expect(find).not.toHaveBeenCalled();
    } finally {
      await w.db.close();
    }
  });
});

describe('askedUp', () => {
  it("gives the ids of the part's entry for a line, and nothing for a line it has no entry for", async () => {
    const w = await world();
    try {
      const { b, line } = await sendUp(w, ['a?', 'c?']);

      expect(await askedUp(w.documents, b, line)).toEqual(['a?', 'c?']);
      expect(await askedUp(w.documents, b, 'another line')).toBeUndefined();
    } finally {
      await w.db.close();
    }
  });
});

describe('the record of a part', () => {
  it('keeps the wait of a part that waits on its epic, and the next answers write computes the state as it does', async () => {
    const w = await world();
    try {
      const b = await w.part('b');
      // The part's wait comes from its epic's questions: it is stored as the epic's is, and its own documents never give it back.
      const epic = await w.runs.change(w.epic.key, (row) => {
        row.currentStep = 'research';
      });
      await w.documents.putDocument(epic, 'questions', '- first?\n');
      await w.db.app
        .get(DataSource)
        .query(
          'UPDATE runs SET state = e.state, state_reason = e.state_reason FROM runs e WHERE e.key = $1 AND runs.key = $2',
          [w.epic.key, b.key],
        );
      const waiting = async () => storedState((await w.runs.findRun(b.key))!);
      const before = await waiting();
      expect(before.reason?.code).toBe('NEEDS_ANSWERS');
      const ask = copy('b', 'first?');

      await changeCopies(w.documents, w.epic, {
        put: [{ line: ask.question, parts: ask, sent: { part: b, questions: ['first?'], holder: 'backlog' } }],
      });
      expect(await waiting()).toEqual(before);

      await w.documents.putDocument(b, 'answers', renderAnswers([['first?', 'yes']]));
      expect((await waiting()).reason?.code).not.toBe('NEEDS_ANSWERS');
    } finally {
      await w.db.close();
    }
  });
});
