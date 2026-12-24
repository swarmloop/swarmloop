import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { DocumentRepository } from '../../history/documents/document.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { answeredBefore, readAnsweredQuestions } from '../../steps/shared/questions/question-parts';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import { readExchangeFacts } from '../../steps/shared/starters/exchange-facts';
import { StarterExchange } from '../../steps/shared/starters/starter-exchange';
import type { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import { askPlanner, readPersonAnswer } from './question';

const AT = '2026-01-01T00:00:00.000Z';

/** One planner turn that answers with `value` and keeps the schema its reply was asked for. */
async function setup(value: object) {
  const db = await repositoryDatabase();
  const runs = db.app.get(RunRepository);
  const chat = new PlanChatStore(runs, db.app.get(DocumentRepository));
  const asked: string[][] = [];
  const conversation = {
    visit: (_opened: unknown, _prompt: unknown, definition: { schema: { describe(): { keys: object } } }) => {
      asked.push(Object.keys(definition.schema.describe().keys));
      return Promise.resolve({ value });
    },
  } as unknown as PlanConversation;
  const run = await runs.openWaiting('ASK-1', '/target');
  const documents = db.app.get(DocumentRepository);
  const deps = { chat, conversation, documents, clock: { iso: () => AT, now: () => Date.parse(AT) } };
  return { db, deps, run, chat, asked, runs, documents };
}

const question = (about?: 'finding'): PlanChatEntry => ({
  key: 'ask-code-review-quality-1',
  role: 'planner',
  kind: 'question',
  from: 'code-review-quality',
  text: 'Which one is meant?',
  at: AT,
  state: 'pending',
  ...(about ? { about } : {}),
});

describe('a planner answers a step question', () => {
  it('records the decision and the instruction on the answer to a question about a finding', async () => {
    const h = await setup({ reply: 'It stands.', finding: 'holds', instruction: ' Fix the parser. ' });
    try {
      const outcome = await askPlanner(h.deps, h.run, question('finding'));

      expect(outcome).toEqual({ kind: 'answered' });
      expect(h.asked[0]).toEqual(expect.arrayContaining(['finding', 'instruction']));
      const { entries } = await h.chat.read(h.run.key);
      expect(entries.find((entry) => entry.kind === 'answer')).toMatchObject({
        key: 'answer-ask-code-review-quality-1',
        text: 'It stands.',
        finding: 'holds',
        instruction: 'Fix the parser.',
      });
    } finally {
      await h.db.close();
    }
  });

  it('leaves the answer to any other question as it was', async () => {
    const h = await setup({ reply: 'Use the cursor.' });
    try {
      await askPlanner(h.deps, h.run, question());

      expect(h.asked[0]).not.toContain('finding');
      const { entries } = await h.chat.read(h.run.key);
      const answer = entries.find((entry) => entry.kind === 'answer');
      expect(answer).toMatchObject({ text: 'Use the cursor.' });
      expect(answer).not.toHaveProperty('finding');
      expect(answer).not.toHaveProperty('instruction');
    } finally {
      await h.db.close();
    }
  });

  it('records the decision when it reads the answer of the person to an escalated finding', async () => {
    const h = await setup({ reply: 'The person ruled it out.', finding: 'ruled-out' });
    try {
      const escalation = { ...question(), key: 'escalate-ask-code-review-quality-1', kind: 'escalation' as const };

      await readPersonAnswer(h.deps, h.run, escalation, question('finding'), 'maria');

      const { entries } = await h.chat.read(h.run.key);
      expect(entries.find((entry) => entry.kind === 'answer')).toMatchObject({ finding: 'ruled-out' });
    } finally {
      await h.db.close();
    }
  });

  it("records the planner's answer in the run's record, so the asker is told it when it asks the line again", async () => {
    const h = await setup({ reply: 'Use the cursor.' });
    try {
      await askPlanner(h.deps, h.run, { ...question(), text: 'Which paging?' });

      const record = readAnsweredQuestions((await h.documents.latestBody(h.run.key, 'answered_questions')) ?? '');
      expect(answeredBefore(record, 'code-review-quality', 'Which paging?')).toBe(
        'The planner decided: Use the cursor.',
      );
    } finally {
      await h.db.close();
    }
  });

  it("tells a part its planner's answer in the launch when the part asks the same line again", async () => {
    const h = await setup({ reply: 'Keep it.' });
    try {
      const epic = await h.runs.openWaiting('EPIC-1', '/target');
      const part = await h.runs.openSubtask('EPIC-1-a2', epic.id, 'a2');
      await askPlanner(h.deps, part, { ...question(), from: 'implement', text: 'Which paging?' });

      const facts = await readExchangeFacts(h.documents, part, epic);
      const exchange = new StarterExchange(h.chat, h.deps.clock);

      expect(exchange.check(part, { question: 'Which paging?' }, facts, 'implement-improve')).toEqual([
        'Which paging? was answered: The planner decided: Keep it.; go on with it and leave it out',
      ]);
    } finally {
      await h.db.close();
    }
  });

  it("records a part's answer under the part's asker, for each line of a question that joins several", async () => {
    const h = await setup({ reply: 'Keep it.' });
    try {
      const epic = await h.runs.openWaiting('EPIC-1', '/target');
      const part = await h.runs.openSubtask('EPIC-1-a2', epic.id, 'a2');

      await askPlanner(h.deps, part, { ...question(), from: 'implement', text: 'Which paging?\nWhich sort?' });

      const record = readAnsweredQuestions((await h.documents.latestBody(part.key, 'answered_questions')) ?? '');
      expect(record.map((item) => [item.asker, item.decide])).toEqual([
        ['subtask:a2', 'Which paging?\nWhich sort?'],
        ['subtask:a2', 'Which paging?'],
        ['subtask:a2', 'Which sort?'],
      ]);
    } finally {
      await h.db.close();
    }
  });

  it("records the planner's decision after it read the answer of the person", async () => {
    const h = await setup({ reply: 'The person ruled it out.' });
    try {
      const escalation = { ...question(), key: 'escalate-ask-code-review-quality-1', kind: 'escalation' as const };

      await readPersonAnswer(h.deps, h.run, escalation, question(), 'maria');

      const record = readAnsweredQuestions((await h.documents.latestBody(h.run.key, 'answered_questions')) ?? '');
      expect(answeredBefore(record, 'code-review-quality', 'Which one is meant?')).toBe(
        'The planner decided: The person ruled it out.',
      );
    } finally {
      await h.db.close();
    }
  });

  it('records nothing for a message of a person that no step asked', async () => {
    const h = await setup({ reply: 'Fine.' });
    try {
      const { from: _from, ...message } = question();

      await askPlanner(h.deps, h.run, message);

      expect(await h.documents.latestBody(h.run.key, 'answered_questions')).toBeNull();
    } finally {
      await h.db.close();
    }
  });
});
