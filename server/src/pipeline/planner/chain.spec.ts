import { storeRun } from '../../testing/store-run.spec-helpers';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { DocumentRepository } from '../../history/documents/document.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState, writeRunState } from '../../history/run-state';
import { handoffText } from '../../steps/shared/visits/handoff';
import { holdServices, seedBacklogTask } from '../../steps/shared/questions/question-holds.spec-helpers';
import type { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import type { Escalated } from '../../steps/shared/subtasks/subtask-ops';
import { imagesOf, readAnsweredQuestions, type PlannerLine } from '../../steps/shared/questions/question-parts';
import { noCheckedPages } from '../subtasks/port.spec-helpers';
import { askedPictures } from '../../contract/backlog/plan-chat';
import { openChainQuestion, PlannerChain } from './chain';

const AT = '2026-01-01T00:00:00.000Z';
const question = { from: 'implement', text: 'a needs b: which retry policy wins' };

/** What a planner turn gives: a reply, an escalation, or no usable reply (null). */
type Turn = { reply: string; escalate?: string } | null;

async function setup() {
  const db = await repositoryDatabase();
  const runs = db.app.get(RunRepository);
  const documents = db.app.get(DocumentRepository);
  const chat = new PlanChatStore(runs, documents);
  const turns: Turn[] = [];
  const epicAnswers: (string | Escalated | null)[] = [];
  const sides: PlannerLine[][] = [];
  const shown: unknown[] = [];
  const sent: { part: string; questions: string[]; holder: string }[] = [];
  const about: unknown[] = [];
  /** The entries each planner turn was started with: what the door tells one input from another by. */
  const inputs: string[][] = [];
  const epicAsks: (string | undefined)[] = [];
  const conversation = {
    chat,
    clock: { iso: () => AT, now: () => Date.parse(AT) },
    checkedPages: noCheckedPages,
    visit: (_opened: unknown, _prompt: unknown, _shape: unknown, _check: unknown, entries: string[]) => {
      inputs.push(entries);
      const turn = turns.shift() ?? null;
      return Promise.resolve(turn ? { value: turn } : null);
    },
  } as unknown as PlanConversation;
  const chain = new PlannerChain(
    {
      askAbout: (_opened, _task, _question, _contract, _asker, attachments, ask) => {
        about.push(attachments);
        epicAsks.push(ask);
        return Promise.resolve(epicAnswers.shift() ?? null);
      },
      // What the real hand-up leaves: the task's question among the questions of its parent's implement step.
      handUp: async (parent, _task, text, lines, { sent: up, ...images }) => {
        if (up) sent.push({ part: up.part.key, questions: up.questions, holder: up.holder });
        sides.push(lines);
        shown.push(images);
        await documents.putDocument(parent, 'subtask_questions', `- ${text}\n`);
        return null;
      },
    },
    conversation,
    documents,
    runs,
    holdServices(db.app, db.clock).holds,
  );
  const epic = await runs.openWaiting('EPIC-1', '/target');
  const task = await runs.openSubtask('EPIC-1-a', epic.id, 'a');
  const alone = await runs.openWaiting('ALONE-1', '/target');
  return {
    db,
    runs,
    documents,
    chat,
    turns,
    epicAnswers,
    sides,
    shown,
    sent,
    about,
    inputs,
    epicAsks,
    chain,
    epic,
    task,
    alone,
  };
}

describe('PlannerChain', () => {
  it('asks the start level first and returns its answer without starting the run', async () => {
    const h = await setup();
    try {
      h.turns.push({ reply: 'Keep it in b.' });

      const asked = await h.chain.askUp(h.alone, question, 0);

      expect(asked).toEqual({ asked: 'run-planner', level: 0, answer: 'Keep it in b.' });
      expect((await h.runs.findRun('ALONE-1'))?.status).toBe('waiting');
      expect(openChainQuestion(await h.chat.read(h.alone.key))).toBeNull();
    } finally {
      await h.db.close();
    }
  });

  it('moves the same question one level up when it is asked again after an answer', async () => {
    const h = await setup();
    try {
      h.epicAnswers.push('First decision.', 'Second decision.');
      const first = await h.chain.askUp(h.task, question, 1);
      const again = await h.chain.askUp(h.task, question, 1);

      expect(first).toEqual({ asked: 'epic-planner', level: 1, answer: 'First decision.' });
      expect(again).toEqual({ asked: 'starter', level: 2, answer: null, lines: [] });
    } finally {
      await h.db.close();
    }
  });

  it("records the answer of the part's own planner under the part's asker", async () => {
    const h = await setup();
    try {
      h.turns.push({ reply: 'Keep it in b.' });
      await h.chain.askUp(h.task, question, 0);

      const record = readAnsweredQuestions((await h.documents.latestBody(h.task.key, 'answered_questions')) ?? '');
      expect(record.map(({ asker, decide, answer }) => [asker, decide, answer])).toEqual([
        ['subtask:a', question.text, 'The planner decided: Keep it in b.'],
      ]);
    } finally {
      await h.db.close();
    }
  });

  it("does not give back the own planner's answer as the person's when the question is asked again", async () => {
    const h = await setup();
    try {
      h.turns.push({ reply: 'Keep it in b.' });
      await h.chain.askUp(h.alone, question, 0);
      const again = await h.chain.askUp(h.alone, question, 0);

      expect(again).toMatchObject({ asked: 'starter', answer: null });
    } finally {
      await h.db.close();
    }
  });

  it('moves the question up when a planner gives no usable reply', async () => {
    const h = await setup();
    try {
      h.turns.push(null);
      h.epicAnswers.push('The epic decides.');

      const asked = await h.chain.askUp(h.task, question, 0);

      expect(asked).toEqual({ asked: 'epic-planner', level: 1, answer: 'The epic decides.' });
    } finally {
      await h.db.close();
    }
  });

  it('sends an escalation straight to the starter', async () => {
    const h = await setup();
    try {
      h.turns.push({ reply: '', escalate: 'Only the person can choose.' });
      h.epicAnswers.push('Never asked.');

      const asked = await h.chain.askUp(h.alone, question, 0);

      expect(asked).toEqual({
        asked: 'starter',
        level: 1,
        answer: null,
        lines: [{ who: 'run planner', text: 'The planner gave no answer.' }],
      });
    } finally {
      await h.db.close();
    }
  });

  it('sends an escalation of an epic-level planner straight to the starter with its words', async () => {
    const h = await setup();
    try {
      h.epicAnswers.push({ escalate: 'The person picks the retry policy.' }, 'Never asked.');

      const asked = await h.chain.askUp(h.task, question, 1);

      const words = [{ who: 'epic planner', text: 'The person picks the retry policy.' }];
      expect(asked).toEqual({ asked: 'starter', level: 2, answer: null, lines: words });
      expect(h.sides).toEqual([words]);
      expect(h.epicAnswers).toEqual(['Never asked.']);
      expect(handoffText(await h.documents.latestBody('EPIC-1-a', 'handoff'))).toBe('');
    } finally {
      await h.db.close();
    }
  });

  it('hands every level that tried to the starter as a line, lowest first', async () => {
    const h = await setup();
    try {
      h.turns.push(null);
      h.epicAnswers.push({ escalate: 'The person picks the retry policy.' });

      await h.chain.askUp(h.task, question, 0);

      expect(h.sides).toEqual([
        [
          { who: 'run planner', text: 'The planner gave no answer.' },
          { who: 'epic planner', text: 'The person picks the retry policy.' },
        ],
      ]);
    } finally {
      await h.db.close();
    }
  });

  it("closes the part's own planner escalation of a plan question as it hands the question up to the epic", async () => {
    const h = await setup();
    try {
      h.turns.push({ reply: '', escalate: 'Do you approve the picture?' });

      await h.chain.askUp(h.task, { from: 'plan', text: 'Do you approve the picture?' }, 0);

      expect(await h.chat.pendingEscalations('EPIC-1-a')).toEqual([]);
      const entries = (await h.chat.read('EPIC-1-a')).entries;
      expect(entries.filter((entry) => entry.kind === 'escalation')).toMatchObject([
        { key: expect.stringMatching(/^escalate-up-/), from: 'plan', state: 'taken' },
      ]);
      expect(h.sides).toHaveLength(1);
    } finally {
      await h.db.close();
    }
  });

  it("leaves the part's own planner escalation of an implement question pending for the epic's planner", async () => {
    const h = await setup();
    try {
      h.turns.push({ reply: '', escalate: 'Which retry policy?' });

      await h.chain.askUp(h.task, question, 0);

      const pending = await h.chat.pendingEscalations('EPIC-1-a');
      expect(pending).toMatchObject([{ from: 'implement', state: 'pending' }]);
      expect(h.sides).toHaveLength(1);
      // The part records the pending escalation its copy stands for.
      expect(h.sent).toEqual([{ part: 'EPIC-1-a', questions: [pending[0].key], holder: 'person' }]);
    } finally {
      await h.db.close();
    }
  });

  it('returns the answer the person gave before and adds no line, also when the starter was reached before', async () => {
    const h = await setup();
    try {
      h.epicAnswers.push(null, null);
      await h.chain.askUp(h.task, question, 1);
      const record = [{ asker: 'subtask:a', decide: question.text, answer: 'Retry twice.', at: AT }];
      await h.documents.putDocument(h.epic, 'answered_questions', JSON.stringify(record));

      const again = await h.chain.askUp(h.task, question, 1);

      expect(again).toEqual({ asked: 'starter', level: 2, answer: 'Retry twice.' });
      expect(h.sides).toHaveLength(1);
    } finally {
      await h.db.close();
    }
  });

  it("returns an answer recorded in the part's own record, matched on the question's own text", async () => {
    const h = await setup();
    try {
      h.epicAnswers.push(null);
      const record = [{ asker: 'subtask:a', decide: question.text, answer: 'Retry twice.', at: AT }];
      await h.documents.putDocument(h.task, 'answered_questions', JSON.stringify(record));

      const asked = await h.chain.askUp(h.task, question, 1);

      expect(asked).toEqual({ asked: 'starter', level: 2, answer: 'Retry twice.' });
      expect(h.sides).toHaveLength(0);
    } finally {
      await h.db.close();
    }
  });

  it('returns the answer the person gave before to a run of no parent, and puts no question', async () => {
    const h = await setup();
    try {
      h.turns.push(null);
      const record = [{ asker: 'implement', decide: question.text, answer: 'Retry twice.', at: AT }];
      await h.documents.putDocument(h.alone, 'answered_questions', JSON.stringify(record));

      const asked = await h.chain.askUp(h.alone, question, 0);

      expect(asked).toEqual({ asked: 'starter', level: 1, answer: 'Retry twice.' });
      // The answer is in the handoff, so the start it allows has another input than the start the door refused.
      expect(handoffText(await h.documents.latestBody('ALONE-1', 'handoff'))).toBe('## implement\nRetry twice.\n');
      expect(await h.documents.latestBody('ALONE-1', 'questions')).toBeNull();
    } finally {
      await h.db.close();
    }
  });

  it('merges the decision of an ancestor into the handoff of the asking run', async () => {
    const h = await setup();
    try {
      h.epicAnswers.push('Keep it in b.');

      await h.chain.askUp(h.task, question, 1);

      expect(handoffText(await h.documents.latestBody('EPIC-1-a', 'handoff'))).toBe('## implement\nKeep it in b.\n');
    } finally {
      await h.db.close();
    }
  });

  it('puts a question at the starter among the questions of the run with the person wait, and asks it once', async () => {
    const h = await setup();
    try {
      h.turns.push(null);

      const asked = await h.chain.askUp(h.alone, question, 0);
      const again = await h.chain.askUp(h.alone, question, 0);

      expect(asked).toMatchObject({ asked: 'starter', level: 1, answer: null });
      expect(again).toEqual({ asked: 'starter', level: 1, answer: null });
      const questions = (await h.documents.latestBody('ALONE-1', 'questions')) ?? '';
      expect(questions.match(/which retry policy wins/g)).toHaveLength(1);
      const run = (await h.runs.findRun('ALONE-1'))!;
      expect(storedState(run).reason?.code).toBe('NEEDS_ANSWERS');
    } finally {
      await h.db.close();
    }
  });

  it('leaves the question no level answers with the backlog planner when the run is a backlog task run', async () => {
    const h = await setup();
    try {
      await storeRun(h.runs, { ...h.alone, currentStep: 'implement' });
      await seedBacklogTask(h.db.app, 'ALONE-1');
      h.turns.push(null);

      await h.chain.askUp(h.alone, question, 0);

      const run = (await h.runs.findRun('ALONE-1'))!;
      expect(storedState(run)).toMatchObject({ state: 'waiting', reason: { code: 'ASKS_PLANNER' } });
    } finally {
      await h.db.close();
    }
  });

  it('releases the part that asked when its question goes up', async () => {
    const h = await setup();
    try {
      await storeRun(h.runs, { ...h.epic, epicAt: '2026-01-01T00:00:00.000Z', currentStep: 'implement' });
      h.epicAnswers.push(null);

      await h.chain.askUp(h.task, question, 1);

      expect(storedState((await h.runs.findRun('EPIC-1-a'))!)).toMatchObject({
        state: 'waiting',
        reason: { code: 'ASKS_PLANNER' },
      });
    } finally {
      await h.db.close();
    }
  });

  it('leaves the question a subtask hands up to a backlog epic with the backlog planner', async () => {
    const h = await setup();
    try {
      await storeRun(h.runs, { ...h.epic, epicAt: '2026-01-01T00:00:00.000Z', currentStep: 'implement' });
      await seedBacklogTask(h.db.app, 'EPIC-1');
      h.epicAnswers.push(null);

      await h.chain.askUp(h.task, question, 1);

      const epic = (await h.runs.findRun('EPIC-1'))!;
      expect(storedState(epic)).toMatchObject({ state: 'waiting', reason: { code: 'ASKS_PLANNER' } });
    } finally {
      await h.db.close();
    }
  });
  describe('a question that shows images and says who approves it', () => {
    const image = (name: string) => ({ id: name, name, size: 3, path: `/files/ALONE-1/images/plan/1/${name}` });
    const picture = (approval: 'person' | 'planner', name = 'a.png') => ({
      from: 'plan',
      text: 'Do you approve the picture of home? Answer OK, or say what to change.',
      attachments: [image(name)],
      approval,
    });

    it('passes a question the person approves up without any planner deciding, and puts its images', async () => {
      const h = await setup();
      try {
        h.turns.push({ reply: 'Never asked.' });
        h.epicAnswers.push('Never asked.');

        const asked = await h.chain.askUp(h.task, picture('person'), 0);

        expect(asked).toMatchObject({ asked: 'starter', answer: null, lines: [] });
        expect(h.turns).toHaveLength(1);
        expect(h.epicAnswers).toEqual(['Never asked.']);
        expect(h.sides).toEqual([[]]);

        const alone = await h.chain.askUp(h.alone, picture('person'), 0);
        expect(alone).toMatchObject({ asked: 'starter', answer: null });
        const stored = JSON.parse((await h.documents.latestBody('ALONE-1', 'question_parts')) ?? '[]');
        expect(stored[0].parts).toMatchObject({ approval: 'person', attachments: [image('a.png')] });
        expect(h.turns).toHaveLength(1);
      } finally {
        await h.db.close();
      }
    });

    it('asks the same words over a redrawn image again, and the same image once', async () => {
      const h = await setup();
      try {
        await h.chain.askUp(h.alone, picture('person'), 0);
        await h.chain.askUp(h.alone, picture('person'), 0);
        await h.chain.askUp(h.alone, picture('person', 'b.png'), 0);

        const entries = await h.chat.pendingEscalations('ALONE-1');
        expect(entries.map((entry) => entry.attachments?.[0].name).sort()).toEqual(['a.png', 'b.png']);
      } finally {
        await h.db.close();
      }
    });

    it('puts an ask again that names another event, and not one that names the same event', async () => {
      const h = await setup();
      try {
        const asking = (ask: string) => ({ ...picture('person'), ask });
        await h.chain.askUp(h.alone, asking('visit-1'), 0);
        // The person answered the first ask: the record names its words, its image and its event.
        const answered = {
          asker: 'plan',
          decide: picture('person').text,
          answer: 'Make it wider.',
          at: AT,
          images: imagesOf(asking('visit-1')),
        };
        await h.documents.putDocument(h.alone, 'answered_questions', JSON.stringify([answered]));
        // Answering closed the open question.
        await h.documents.putDocument(h.alone, 'questions', '');
        await h.documents.putDocument(h.alone, 'question_parts', '[]');

        const same = await h.chain.askUp(h.alone, asking('visit-1'), 0);
        expect(same).toMatchObject({ asked: 'starter', answer: 'Make it wider.' });

        const again = await h.chain.askUp(h.alone, asking('visit-2'), 0);
        expect(again).toMatchObject({ asked: 'starter', answer: null });
        const stored = JSON.parse((await h.documents.latestBody('ALONE-1', 'question_parts')) ?? '[]');
        expect(stored.map((item: { parts: { ask?: string } }) => item.parts.ask)).toContain('visit-2');
        expect(stored).toHaveLength(1);

        await h.chain.askUp(h.alone, asking('visit-2'), 0);
        const repeated = JSON.parse((await h.documents.latestBody('ALONE-1', 'question_parts')) ?? '[]');
        expect(repeated).toHaveLength(1);
      } finally {
        await h.db.close();
      }
    });

    it('starts the planner with the event of an ask, so the same words over the same pictures are another input', async () => {
      const h = await setup();
      try {
        h.turns.push({ reply: 'OK.' }, { reply: 'OK again.' }, { reply: 'OK, plain.' });
        await h.chain.askUp(h.alone, { ...picture('planner'), ask: 'visit-1' }, 0);
        await h.chain.askUp(h.alone, { ...picture('planner'), ask: 'visit-2' }, 0);
        await h.chain.askUp(h.alone, picture('planner', 'b.png'), 0);

        const [first, second, plain] = h.inputs;
        expect(first).toContain('visit-1');
        expect(second).toContain('visit-2');
        expect(second).not.toEqual(first);
        expect(plain).toEqual([picture('planner').text]);

        h.epicAnswers.push('OK.');
        await h.chain.askUp(h.task, { ...picture('planner'), ask: 'visit-3' }, 0);
        expect(h.epicAsks).toEqual(['visit-3']);
      } finally {
        await h.db.close();
      }
    });

    it('hands the event of an ask up with the question of a part, and none for an ask without one', async () => {
      const h = await setup();
      try {
        await h.chain.askUp(h.task, { ...picture('person'), ask: 'visit-1' }, 0);
        await h.chain.askUp(h.task, picture('person', 'b.png'), 0);

        expect(h.shown).toEqual([
          { attachments: [image('a.png')], approval: 'person', ask: 'visit-1' },
          { attachments: [image('b.png')], approval: 'person' },
        ]);
      } finally {
        await h.db.close();
      }
    });

    it('lets only the top planner answer a question the planner approves, and never the person', async () => {
      const h = await setup();
      try {
        h.epicAnswers.push('OK');
        const above = await h.chain.askUp(h.task, picture('planner'), 0);
        expect(above).toMatchObject({ asked: 'epic-planner', level: 1, answer: 'OK' });

        h.turns.push({ reply: 'OK, it follows the rules.' });
        const alone = await h.chain.askUp(h.alone, picture('planner'), 0);
        expect(alone).toMatchObject({ asked: 'run-planner', level: 0 });
        expect(alone.answer).toBe('OK, it follows the rules.');

        h.turns.push({ reply: '', escalate: 'Make the card wider.' });
        const escalated = await h.chain.askUp(h.alone, picture('planner', 'c.png'), 0);
        expect(escalated).toMatchObject({ asked: 'run-planner', answer: 'Make the card wider.' });
        // The question and the planner's words are recorded as answered, so no person is asked.
        expect(await h.documents.latestBody('ALONE-1', 'answers')).toContain(
          'answer: The planner decided: Make the card wider.',
        );
        expect(await h.chat.pendingEscalations('ALONE-1')).toEqual([]);
      } finally {
        await h.db.close();
      }
    });

    it('answers a question the planner approves even when the top planner gave no usable reply, and never asks the person', async () => {
      const h = await setup();
      try {
        h.turns.push(null);

        const asked = await h.chain.askUp(h.alone, picture('planner'), 0);

        expect(asked).toMatchObject({ asked: 'run-planner', level: 0 });
        expect(asked.answer).toContain('not approved yet');
        expect(await h.documents.latestBody('ALONE-1', 'question_parts')).toBeNull();
      } finally {
        await h.db.close();
      }
    });

    it('hands a picture question of a subtask up with its images and its approver', async () => {
      const h = await setup();
      try {
        await h.chain.askUp(h.task, picture('person'), 0);

        expect(h.shown).toEqual([{ attachments: [image('a.png')], approval: 'person' }]);
        // A picture stands for no ask of the part's own: its record lists nothing.
        expect(h.sent).toEqual([{ part: 'EPIC-1-a', questions: [], holder: 'person' }]);
      } finally {
        await h.db.close();
      }
    });

    /** The kinds of the entries of a run's chat that hold the pictures of asks, oldest first. */
    const recorded = async (chat: PlanChatStore, key: string) =>
      (await chat.read(key)).entries.filter((entry) => entry.attachments?.length).map((entry) => entry.kind);

    it('leaves one entry with its pictures for a run that asks its own planner', async () => {
      const h = await setup();
      try {
        h.turns.push({ reply: 'OK, it follows the rules.' });
        await h.chain.askUp(h.alone, picture('planner'), 0);

        expect(await recorded(h.chat, 'ALONE-1')).toEqual(['question']);
        expect(askedPictures(await h.chat.read('ALONE-1'))).toEqual([[image('a.png')]]);
      } finally {
        await h.db.close();
      }
    });

    it('leaves one entry with its pictures for a run of no parent that asks the person, also when asked again', async () => {
      const h = await setup();
      try {
        await h.chain.askUp(h.alone, picture('person'), 0);
        await h.chain.askUp(h.alone, picture('person'), 0);

        expect(await recorded(h.chat, 'ALONE-1')).toEqual(['escalation']);
      } finally {
        await h.db.close();
      }
    });

    it("leaves one entry with its pictures in a part's own chat, of the kind of who approves, also when asked again", async () => {
      const h = await setup();
      try {
        await h.chain.askUp(h.task, picture('person'), 0);
        await h.chain.askUp(h.task, picture('person'), 0);
        expect(await recorded(h.chat, 'EPIC-1-a')).toEqual(['escalation']);
        expect(askedPictures(await h.chat.read('EPIC-1-a'))).toEqual([[image('a.png')]]);

        const other = await h.runs.openSubtask('EPIC-1-b', h.epic.id, 'b');
        h.epicAnswers.push('OK');
        await h.chain.askUp(other, picture('planner'), 0);
        expect(await recorded(h.chat, 'EPIC-1-b')).toEqual(['question']);
      } finally {
        await h.db.close();
      }
    });

    it('records the pictures of an ask the person answered before, which no entry of the chat holds', async () => {
      const h = await setup();
      try {
        const ask = picture('person');
        const images = ask.attachments.map((file) => file.path).join('\n');
        const record = [{ asker: 'plan', decide: ask.text, answer: 'OK', at: AT, images }];
        await h.documents.putDocument(h.alone, 'answered_questions', JSON.stringify(record));

        const asked = await h.chain.askUp(h.alone, ask, 0);

        expect(asked).toMatchObject({ asked: 'starter', answer: 'OK' });
        expect(await recorded(h.chat, 'ALONE-1')).toEqual(['escalation']);
      } finally {
        await h.db.close();
      }
    });

    it('writes no entry with pictures for a question without pictures', async () => {
      const h = await setup();
      try {
        await h.chain.askUp(h.task, { ...question, approval: 'person' }, 0);

        const { entries } = await h.chat.read('EPIC-1-a');
        expect(entries.filter((entry) => entry.key.startsWith('asked-'))).toEqual([]);
      } finally {
        await h.db.close();
      }
    });

    it("asks the epic's planner with the pictures of the part's question", async () => {
      const h = await setup();
      try {
        h.epicAnswers.push('OK');
        await h.chain.askUp(h.task, picture('planner'), 0);

        expect(h.about).toEqual([[image('a.png')]]);
      } finally {
        await h.db.close();
      }
    });

    it('leaves a question the planner approves in a backlog run with the backlog planner, undecided', async () => {
      const h = await setup();
      try {
        await storeRun(h.runs, { ...h.alone, currentStep: 'plan' });
        await seedBacklogTask(h.db.app, 'ALONE-1');
        h.turns.push({ reply: 'Never asked.' });

        const asked = await h.chain.askUp(h.alone, picture('planner'), 0);

        expect(asked).toMatchObject({ asked: 'starter', answer: null });
        expect(h.turns).toHaveLength(1);
        const run = (await h.runs.findRun('ALONE-1'))!;
        expect(storedState(run)).toMatchObject({ state: 'waiting', reason: { code: 'ASKS_PLANNER' } });
      } finally {
        await h.db.close();
      }
    });
    describe('while the epic is in a pass', () => {
      const running = async (h: Awaited<ReturnType<typeof setup>>) =>
        h.runs.change('EPIC-1', (row) => {
          Object.assign(row, { epicAt: AT, currentStep: 'implement' });
          writeRunState(row, { status: 'running' });
        });

      it('hands a picture the person approves up once, with its images and approver', async () => {
        const h = await setup();
        try {
          await running(h);
          h.epicAnswers.push('Never asked.');
          h.turns.push({ reply: 'Never asked.' });

          await h.chain.askUp(h.task, { ...picture('person'), ask: 'visit-1' }, 0);
          await h.chain.askUp(h.task, { ...picture('person'), ask: 'visit-1' }, 0);

          expect(h.shown).toEqual([{ attachments: [image('a.png')], approval: 'person', ask: 'visit-1' }]);
          expect(h.epicAnswers).toEqual(['Never asked.']);
          expect(h.turns).toHaveLength(1);
        } finally {
          await h.db.close();
        }
      });

      it("hands a picture the planner approves up to the backlog's planner once", async () => {
        const h = await setup();
        try {
          await seedBacklogTask(h.db.app, 'EPIC-1');
          await running(h);
          h.epicAnswers.push('Never asked.');

          await h.chain.askUp(h.task, picture('planner'), 0);
          await h.chain.askUp(h.task, picture('planner'), 0);

          expect(h.shown).toEqual([{ attachments: [image('a.png')], approval: 'planner' }]);
          expect(h.sent).toEqual([{ part: 'EPIC-1-a', questions: [], holder: 'backlog' }]);
          expect(h.epicAnswers).toEqual(['Never asked.']);
        } finally {
          await h.db.close();
        }
      });

      it('hands a refused start up when no ask is pending in the part chat', async () => {
        const h = await setup();
        try {
          await running(h);
          h.turns.push({ reply: '', escalate: 'Which order?' });

          await h.chain.askUp(h.task, { from: 'plan', text: 'Which order?' }, 0);

          expect(h.sides).toHaveLength(1);
        } finally {
          await h.db.close();
        }
      });

      it("leaves an implement escalation pending in the part's chat for the pass to read", async () => {
        const h = await setup();
        try {
          await running(h);
          h.turns.push({ reply: '', escalate: 'Which retry policy?' });

          await h.chain.askUp(h.task, question, 0);

          expect(h.sides).toEqual([]);
          expect(await h.chat.pendingEscalations('EPIC-1-a')).toMatchObject([{ from: 'implement', state: 'pending' }]);
        } finally {
          await h.db.close();
        }
      });
    });
  });
});
