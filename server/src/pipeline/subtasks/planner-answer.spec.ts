import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { askedPictures, type PlanChatEntry } from '../../contract/backlog/plan-chat';
import type { RunEntity } from '../../history/entities';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { renderQuestions } from '../../steps/research/record';
import { readAnsweredQuestions } from '../../steps/shared/questions/question-parts';
import { DocumentRepository } from '../../history/documents/document.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';
import { openQuestions, renderAnswers } from '../../steps/shared/questions/answers';
import { escalationLine } from '../../steps/shared/questions/escalation-line';
import { SubtaskPlannerAnswer } from './planner-answer';
import { closedRefusal } from '../../steps/shared/questions/part-asks';
import { asksForStarter } from '../../steps/shared/starters/starter-asks';
import type { StarterAnswerResult } from '../../agent-result/definitions/starter/answer';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { PlanConversation } from '../../steps/shared/planning/plan-conversation';

describe("the parent's answer to a part with a plan", () => {
  it('refuses an answer that adds a task with a file of a read-only repository, with the reason', async () => {
    const checked: string[] = [];
    const conversation = {
      chat: {
        read: async () => ({ entries: [], revisions: [] }),
        appendEntry: async () => undefined,
        markTaken: async () => undefined,
      },
      clock: new FakeClock(),
      ordered: <T>(_key: string, _turn: unknown, work: () => Promise<T>) => work(),
      docs: { ofRun: async () => new Map([['demo', []]]) },
      access: { readOnlyAmong: async (_run: RunEntity, names: string[]) => names.filter((name) => name === 'demo') },
      visit: async (_opened: unknown, _prompt: unknown, _definition: unknown, check: (value: unknown) => string[]) => {
        const errors = check({
          decision: 'c joins the epic.',
          addTask: [
            {
              id: 'c',
              title: 'Task c',
              description: 'Do c.',
              depends: [],
              files: ['demo/c.ts'],
              proof: 'c.spec.ts',
              covers: [],
            },
          ],
        });
        checked.push(...errors);
        return { value: { decision: 'Done.' } };
      },
    };
    const planner = new SubtaskPlannerAnswer(
      { putDocument: async () => undefined } as never,
      { submit: jest.fn() } as never,
      { resume: jest.fn() } as never,
      conversation as never,
      {} as never,
    );
    const opened = { run: { key: 'PROJ-1' }, startedAt: '2026-01-01T00:00:00.000Z' };
    const plan = { tasks: [], requirements: [], keep: [], mechanisms: [], spent: [] };

    await planner.askAbout(opened as never, { id: 'a' } as never, 'Which file?', '- api (owner a): the api\n', plan);

    expect(checked).toEqual(['demo/c.ts: the repository demo is read only and the file cannot be changed']);
  });
});

describe("the parent's chat when a part asks about pictures", () => {
  it("carries the pictures of the question on the parent's question entry, which is no ask of the parent", async () => {
    const entries: PlanChatEntry[] = [];
    const conversation = {
      chat: {
        read: async () => ({ entries, revisions: [] }),
        appendEntry: async (_key: string, entry: PlanChatEntry) => void entries.push(entry),
      },
      clock: new FakeClock(),
      ordered: <T>(_key: string, _turn: unknown, work: () => Promise<T>) => work(),
      visit: async () => ({ value: { decision: 'OK.' } }),
    };
    const planner = new SubtaskPlannerAnswer(
      { putDocument: async () => undefined } as never,
      { submit: jest.fn() } as never,
      { resume: jest.fn() } as never,
      conversation as never,
      {} as never,
    );
    const opened = { run: { key: 'EPIC-1' }, startedAt: '2026-01-01T00:00:00.000Z' };
    const pictures = [{ id: 'a.png', name: 'a.png', size: 3, path: '/files/EPIC-1-a/images/plan/1/a.png' }];

    await planner.askAbout(opened as never, { id: 'a' } as never, 'Approve?', '', undefined, undefined, pictures);

    const question = entries.find((entry) => entry.kind === 'question');
    expect(question).toMatchObject({ key: 'ask-a-2026-01-01T00:00:00.000Z', attachments: pictures });
    expect(question?.from).toBeUndefined();
    expect(askedPictures({ entries, revisions: [] })).toEqual([]);
    expect(entries.filter((entry) => entry.attachments?.length)).toHaveLength(1);
  });
});

describe('the parent finds what a subtask asks at plan and implement', () => {
  const escalation = {
    key: 'escalate-ask-1',
    role: 'planner',
    kind: 'escalation',
    from: 'implement',
    text: 'Which pagination?',
    at: '2026-01-01T00:00:00.000Z',
    state: 'pending',
  } as PlanChatEntry;

  function answerer(stored: Record<string, string>, entries: PlanChatEntry[]) {
    const appended: PlanChatEntry[] = [];
    const taken: string[] = [];
    const chat = {
      read: async () => ({ entries: [...entries, ...appended], revisions: [] }),
      answersFor: async (_key: string, step: string) =>
        [...entries, ...appended]
          .filter((entry) => entry.kind === 'answer' && entry.from === step && entry.state === 'pending')
          .sort((a, b) => a.at.localeCompare(b.at)),
      appendEntry: async (_key: string, entry: PlanChatEntry) => void appended.push(entry),
      markTaken: async (_key: string, keys: string[]) => void taken.push(...keys),
    };
    const resume = jest.fn().mockResolvedValue('accepted');
    const written: Record<string, string> = {};
    const documents = {
      latestBody: async (_key: string, kind: string) => written[kind] ?? stored[kind] ?? null,
      latestDocument: async (_key: string, kind: string) => (kind in stored ? { id: 7, body: stored[kind] } : null),
      latestDocuments: async () => [],
      putDocument: async (_run: RunEntity, kind: string, body: string) => void (written[kind] = body),
      appendLatest: async (_run: RunEntity, kind: string, change: (latest: string) => string) =>
        void (written[kind] = change(written[kind] ?? stored[kind] ?? '')),
    };
    const submit = jest.fn().mockResolvedValue(undefined);
    const planner = new SubtaskPlannerAnswer(
      documents as never,
      { submit } as never,
      { resume } as never,
      { chat, clock: new FakeClock() } as never,
      { findRun: async () => null } as never,
    );
    return { planner, appended, taken, resume, submit, written };
  }

  it("finds a plan's question in the questions of the run", async () => {
    const stored = {
      questions: renderQuestions(['Which column?']),
      plan_result: ARTIFACTS.planResult.format({
        summary: [],
        plan: [],
        questions: [],
        question: 'Which column?',
        contract: [],
        tasks: [],
        keep: [],
      }),
    };
    const run = { key: 'child', status: 'waiting', currentStep: 'plan' } as RunEntity;
    expect(await answerer(stored, []).planner.asking(run)).toBe(true);
    const answers = `question: Which column?\nanswer: int\n`;
    expect(await answerer({ ...stored, answers }, []).planner.asking(run)).toBe(false);
  });

  it("finds an implement escalation, and closes it when the parent's answer is delivered", async () => {
    const run = { key: 'child', status: 'waiting', currentStep: 'implement' } as RunEntity;
    const { planner, appended, taken, resume } = answerer({}, [escalation]);
    expect(await planner.asking(run)).toBe(true);

    await planner.deliver(run, 'The person answered: Use a cursor.');

    expect(appended).toMatchObject([{ kind: 'answer', from: 'implement', text: 'The person answered: Use a cursor.' }]);
    expect(taken).toEqual(['escalate-ask-1']);
    expect(resume).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'child' }),
      expect.objectContaining({ by: 'planner', level: 0 }),
    );
  });

  it.each([
    ['an answer the planner decided', 'The planner decided: Use a cursor.', 'planner'],
    ['an answer the person gave', 'The person answered: Use a cursor.', 'person'],
    ['an answer written before heads', 'Use a cursor.', 'person'],
  ])('hands %s down bare, with the source its head names, so it is headed once', async (_name, stored, source) => {
    const run = { key: 'child', status: 'waiting', currentStep: 'research' } as RunEntity;
    const { planner, submit } = answerer({ questions: renderQuestions(['Which?']) }, []);

    await planner.deliver(run, stored);

    expect(submit).toHaveBeenCalledWith(
      'answer',
      'child',
      { answers: [{ kind: 'question', id: 'Which?', body: 'Use a cursor.' }], source },
      expect.anything(),
    );
  });

  it("writes the planner's decision into the chat of a part at implement headed as the planner's", async () => {
    const run = { key: 'child', status: 'waiting', currentStep: 'implement' } as RunEntity;
    const { planner, appended } = answerer({}, [escalation]);

    await planner.deliver(run, 'The planner decided: Use a cursor.');

    expect(appended).toMatchObject([{ kind: 'answer', from: 'implement', text: 'The planner decided: Use a cursor.' }]);
  });

  it("records a planner's answer to a part's implement ask in the part's answers and answered questions", async () => {
    const part = {
      key: 'child',
      status: 'waiting',
      currentStep: 'implement',
      taskId: 'a2',
      parentRunId: 1,
    } as RunEntity;
    const { planner, written } = answerer({}, [escalation]);

    await planner.deliver(part, 'The planner decided: Use a cursor.');

    expect(written.answers).toBe('question: Which pagination?\nanswer: The planner decided: Use a cursor.\n');
    expect(readAnsweredQuestions(written.answered_questions)).toEqual([
      {
        asker: 'subtask:a2',
        decide: 'Which pagination?',
        answer: 'The planner decided: Use a cursor.',
        at: expect.any(String),
      },
    ]);
  });

  it('keeps the answer recorded when the gate holds the start back for a stopped task', async () => {
    const run = { key: 'child', status: 'waiting', currentStep: 'implement' } as RunEntity;
    const { planner, appended, taken, resume } = answerer({}, [escalation]);
    resume.mockResolvedValue('stopped');

    await expect(planner.deliver(run, 'Use a cursor.')).resolves.toBe('sent');

    expect(appended).toMatchObject([
      { key: 'answer-escalate-ask-1', kind: 'answer', text: 'The person answered: Use a cursor.' },
    ]);
    // The escalation is closed, so the answer is read once the person resumes the task, and no later pass asks again.
    expect(taken).toEqual(['escalate-ask-1']);
  });

  it("records the planner's typed finding for the subtask's review next to the answer it sends", async () => {
    const run = { key: 'child', status: 'waiting', currentStep: 'code-review' } as RunEntity;
    const stored = { review_questions: renderQuestions(['quality still returns: x. Which holds?']) };
    const { planner, appended, submit } = answerer(stored, []);
    jest.spyOn(planner, 'askAbout').mockResolvedValue({ decision: 'It is fine.', finding: 'ruled-out' });

    await planner.answer({} as never, run, { id: 'a' } as never, '');

    expect(appended).toMatchObject([
      { kind: 'answer', from: 'code-review', finding: 'ruled-out', text: 'It is fine.' },
    ]);
    expect(submit).toHaveBeenCalled();
  });

  it('does not find a question that waits for the own planner of the subtask', async () => {
    const run = { key: 'child', status: 'waiting', currentStep: 'implement' } as RunEntity;
    const question = { ...escalation, key: 'ask-1', kind: 'question' } as PlanChatEntry;
    expect(await answerer({}, [question]).planner.asking(run)).toBe(false);
  });

  describe("a part's refused escalation with its own planner's earlier answer", () => {
    const run = { key: 'child', status: 'waiting', currentStep: 'implement' } as RunEntity;
    const asked = (key: string, state: 'taken' | 'pending', at: string): PlanChatEntry => ({
      key,
      role: 'planner',
      kind: 'question',
      from: 'implement',
      text: 'Which pagination?',
      at,
      state,
    });
    const earlier = [
      asked('ask-0', 'taken', '2025-12-31T00:00:00.000Z'),
      {
        key: 'answer-ask-0',
        role: 'planner',
        kind: 'answer',
        from: 'implement',
        text: 'Cursor, as in the brief.',
        at: '2025-12-31T00:00:10.000Z',
        state: 'taken',
      } as PlanChatEntry,
      asked('ask-1', 'taken', '2025-12-31T23:59:00.000Z'),
    ];

    it("shows the epic's planner the earlier answer next to the question", async () => {
      const { planner } = answerer({}, [...earlier, { ...escalation, at: '2026-01-01T00:00:00.000Z' }]);
      const askAbout = jest.spyOn(planner, 'askAbout').mockResolvedValue({ decision: 'Use a cursor.' });

      await planner.answer({} as never, run, { id: 'a' } as never, '');

      const [, , questions] = askAbout.mock.calls[0];
      expect(questions).toContain("Which pagination?\n\nThe planner's earlier answer: Cursor, as in the brief.");
    });

    it('keeps the questions the person is asked as the question alone', async () => {
      const { planner, written } = answerer({}, [...earlier, escalation]);
      jest.spyOn(planner, 'askAbout').mockResolvedValue({ escalate: 'Which one?' });

      await planner.answer({} as never, run, { id: 'a' } as never, '');

      expect(written[ARTIFACTS.questions.kind]).toBe(renderQuestions(['Which pagination?']));
    });
  });

  describe('a part whose own planner answered', () => {
    const run = { key: 'child', status: 'waiting', currentStep: 'implement' } as RunEntity;
    const pendingAnswer = {
      key: 'answer-ask-1',
      role: 'planner',
      kind: 'answer',
      from: 'implement',
      text: 'Fix the two tests.',
      at: '2025-12-31T00:00:00.000Z',
      state: 'pending',
    } as PlanChatEntry;
    const closedPlanEscalation = {
      ...escalation,
      key: 'escalate-up-a07570990e',
      from: 'plan',
      state: 'taken',
    } as PlanChatEntry;

    it('is not asking the epic for an answer the part reads itself', async () => {
      expect(await answerer({}, [pendingAnswer]).planner.asking(run)).toBe(false);
    });

    it('is not asking for the answer when its plan escalation was closed as the chain handed it up', async () => {
      expect(await answerer({}, [closedPlanEscalation, pendingAnswer]).planner.asking(run)).toBe(false);
    });

    it('names the start by the newest answer the step waits for, and the same delivery again by the same name', async () => {
      // The second delivery starts from the chat as the first found it: its answer entry was not stored yet.
      const first = answerer({}, [pendingAnswer, escalation]);
      const again = answerer({}, [pendingAnswer, escalation]);

      await first.planner.deliver(run, 'The planner decided: Use a cursor.');
      await again.planner.deliver(run, 'The planner decided: Use a cursor.');

      const events = [...first.resume.mock.calls, ...again.resume.mock.calls].map(([, request]) => request.event);
      expect(events).toEqual(['subtask-answer-escalate-ask-1', 'subtask-answer-escalate-ask-1']);
    });

    it('asks the epic with the text of the escalation for the starter, never with no text', async () => {
      const { planner } = answerer({}, [closedPlanEscalation, pendingAnswer, escalation]);
      expect(await planner.asking(run)).toBe(true);
      const askAbout = jest.spyOn(planner, 'askAbout').mockResolvedValue({ decision: 'Use a cursor.' });

      await planner.answer({} as never, run, { id: 'a' } as never, '');

      const [, , questions] = askAbout.mock.calls[0];
      expect(questions).toContain('Which pagination?');
      expect(questions.trim()).not.toBe('');
    });
  });
});

describe("a part's question handed up to its epic", () => {
  async function handUps() {
    const db = await repositoryDatabase();
    const documents = db.app.get(DocumentRepository);
    const runs = db.app.get(RunRepository);
    const epic = await runs.openWaiting('EPIC-1', '/target');
    const [a, b] = [
      await runs.openSubtask('EPIC-1-a', epic.id, 'a', epic.startedBy, epic.agents),
      await runs.openSubtask('EPIC-1-b', epic.id, 'b', epic.startedBy, epic.agents),
    ];
    const planner = new SubtaskPlannerAnswer(
      documents,
      {} as never,
      {} as never,
      {
        chat: {},
        clock: new FakeClock(),
      } as never,
      runs,
    );
    const lines = async () => openQuestions((await documents.latestBody('EPIC-1', 'subtask_questions')) ?? '', []);
    return { db, documents, epic, a, b, planner, lines };
  }

  it('keeps both questions when two parts hand up together', async () => {
    const h = await handUps();
    try {
      await Promise.all([
        h.planner.handUp(h.epic, 'a', 'which store?', []),
        h.planner.handUp(h.epic, 'b', 'which port?', []),
      ]);

      expect((await h.lines()).map((line) => line.startsWith('Subtask a') || line.startsWith('Subtask b'))).toEqual([
        true,
        true,
      ]);
    } finally {
      await h.db.close();
    }
  });

  it('stores the record on the part when it says what it sent up, and none without it', async () => {
    const h = await handUps();
    try {
      await h.planner.handUp(h.epic, 'b', 'which port?', []);
      expect(await h.documents.latestBody('EPIC-1-b', 'question_record')).toBeNull();

      await h.planner.handUp(h.epic, 'a', 'which store?', [], {
        sent: { part: h.a, questions: ['escalate-1'], holder: 'backlog' },
      });

      const [line] = (await h.lines()).filter((item) => item.startsWith('Subtask a'));
      expect(JSON.parse((await h.documents.latestBody('EPIC-1-a', 'question_record')) ?? '')).toEqual([
        { line, questions: ['escalate-1'], holder: 'backlog' },
      ]);
      const parts = JSON.parse((await h.documents.latestBody('EPIC-1', 'question_parts')) ?? '') as object[];
      expect(JSON.stringify(parts)).not.toContain('escalate-1');
    } finally {
      await h.db.close();
    }
  });
});

describe("a planner's answer closes only the asks it was given for", () => {
  const AT = '2026-01-01T00:00:00.000Z';
  const ask = (key: string, text: string, at: string): PlanChatEntry => ({
    key,
    role: 'planner',
    kind: 'escalation',
    from: 'implement',
    text,
    at,
    state: 'pending',
  });
  const part = {
    key: 'child',
    id: 7,
    status: 'waiting',
    currentStep: 'implement',
    taskId: 'a',
    parentRunId: 1,
  } as RunEntity;

  /** A part at implement with these asks in its chat, and an epic chat, as far as a turn of the planner reads them. */
  function world(asks: PlanChatEntry[]) {
    const chats = new Map<string, PlanChatEntry[]>([
      ['child', asks],
      ['epic', []],
    ]);
    const chat = {
      read: async (key: string) => ({ entries: [...(chats.get(key) ?? [])], revisions: [] }),
      answersFor: async (key: string, step: string) =>
        (chats.get(key) ?? []).filter((e) => e.kind === 'answer' && e.from === step && e.state === 'pending'),
      appendEntry: async (key: string, entry: PlanChatEntry) => {
        const list = chats.get(key) ?? [];
        if (!list.some((item) => item.key === entry.key)) list.push(entry);
        chats.set(key, list);
      },
      markTaken: async (key: string, keys: string[]) => {
        for (const entry of chats.get(key) ?? []) if (keys.includes(entry.key)) entry.state = 'taken';
      },
    };
    const written: Record<string, string> = {};
    const documents = {
      latestBody: async (_key: string, kind: string) => written[kind] ?? null,
      latestDocument: async () => null,
      latestDocuments: async () => [],
      putDocument: async (_run: RunEntity, kind: string, body: string) => void (written[kind] = body),
      appendLatest: async (_run: RunEntity, kind: string, change: (latest: string) => string) =>
        void (written[kind] = change(written[kind] ?? '')),
    };
    const resume = jest.fn().mockResolvedValue('accepted');
    const submit = jest.fn().mockResolvedValue(undefined);
    const planner = new SubtaskPlannerAnswer(
      documents as never,
      { submit } as never,
      { resume } as never,
      { chat, clock: new FakeClock() } as never,
      { findRun: async () => null, findById: async () => null, change: jest.fn() } as never,
    );
    const open = async () => asksForStarter(await chat.read('child')).map((entry) => entry.key);
    const epicChat = () => chats.get('epic') ?? [];
    return { planner, chat, chats, written, resume, submit, open, epicChat };
  }
  const opened = { run: { key: 'epic' }, startedAt: AT } as never;
  const turn = (planner: SubtaskPlannerAnswer) => planner.answer(opened, part, { id: 'a' } as never, '');

  it('changes nothing when every ask the turn was about was answered meanwhile, and says so in one line', async () => {
    const { planner, chat, written, resume, submit, epicChat } = world([ask('escalate-1', 'Which one?', AT)]);
    jest.spyOn(planner, 'askAbout').mockImplementation(async () => {
      await chat.markTaken('child', ['escalate-1']);
      return { decision: 'Use a cursor.' };
    });

    expect(await turn(planner)).toBe('closed');

    expect(written).toEqual({});
    expect(resume).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(epicChat().map((entry) => entry.key)).toEqual([`late-a-${AT}`]);
  });

  it('closes the asks still open when one of three was answered meanwhile, and leaves a newer ask open', async () => {
    const { planner, chat, open, chats, written, resume } = world([
      ask('escalate-1', 'First?', '2026-01-01T00:00:01.000Z'),
      ask('escalate-2', 'Second?', '2026-01-01T00:00:02.000Z'),
      ask('escalate-3', 'Third?', '2026-01-01T00:00:03.000Z'),
    ]);
    written.questions = renderQuestions(['First?', 'Second?', 'Third?']);
    jest.spyOn(planner, 'askAbout').mockImplementation(async () => {
      await chat.markTaken('child', ['escalate-2']);
      await chat.appendEntry('child', ask('escalate-4', 'Newer?', '2026-01-01T00:00:04.000Z'));
      return { decision: 'Use a cursor.' };
    });

    const result = await turn(planner);

    expect(result).toMatchObject({ open: ['First?', 'Third?'] });
    expect(await open()).toEqual(['escalate-4']);
    expect(chats.get('child')?.find((entry) => entry.key === 'answer-escalate-1')).toMatchObject({
      text: 'The planner decided: Use a cursor.',
    });
    // The line of the ask that was answered meanwhile is not this answer's to remove.
    expect(openQuestions(written.questions, [])).toEqual(['Second?']);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('hands up only the lines still open, and keeps a newer ask open', async () => {
    const { planner, chat, open, written } = world([
      ask('escalate-1', 'First?', '2026-01-01T00:00:01.000Z'),
      ask('escalate-2', 'Second?', '2026-01-01T00:00:02.000Z'),
    ]);
    jest.spyOn(planner, 'askAbout').mockImplementation(async () => {
      await chat.markTaken('child', ['escalate-1']);
      await chat.appendEntry('child', ask('escalate-3', 'Newer?', '2026-01-01T00:00:03.000Z'));
      return { escalate: 'Which one?' };
    });

    const result = await turn(planner);

    expect(result).toMatchObject({ given: { escalate: 'Which one?' }, open: ['Second?'] });
    expect(written.questions).toBe(renderQuestions(['Second?']));
    expect(await open()).toEqual(['escalate-2', 'escalate-3']);
  });

  it('changes nothing when the person answered the ask on the part page while the turn ran', async () => {
    const asked = ask('escalate-1', 'Which one?', AT);
    const { planner, written, resume, submit, epicChat } = world([asked]);
    jest.spyOn(planner, 'askAbout').mockImplementation(async () => {
      written.answers = renderAnswers([[escalationLine(asked), 'The cursor.']]);
      return { decision: 'Use an offset.' };
    });

    expect(await turn(planner)).toBe('closed');

    expect(written.answers).toBe(renderAnswers([[escalationLine(asked), 'The cursor.']]));
    expect(resume).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(epicChat().map((entry) => entry.key)).toEqual([`late-a-${AT}`]);
  });

  it('names a multi-line ask by ids that a later delivery finds open, and closes it', async () => {
    const { planner, open, resume } = world([ask('escalate-1', 'Which one?\nOr the other?', AT)]);
    jest.spyOn(planner, 'askAbout').mockResolvedValue({ escalate: 'Not sure.' });

    const result = await turn(planner);
    if (result === 'closed') throw new Error('the ask was still open');
    await planner.deliver(part, 'The person answered: x', result.ids);

    expect(result.ids).toContain('escalate-1');
    expect(await open()).toEqual([]);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('keeps a question asked during the turn open when the answer closes a hand-back', async () => {
    const back = { ...ask('handback-implement-e1-0', 'Hand back?', '2026-01-01T00:00:01.000Z') };
    const { planner, chat, open } = world([back]);
    jest.spyOn(planner, 'askAbout').mockImplementation(async () => {
      await chat.appendEntry('child', ask('handback-implement-e2-0', 'Newer?', '2026-01-01T00:00:02.000Z'));
      return { decision: 'Go on.' };
    });

    await turn(planner);

    expect(await open()).toEqual(['handback-implement-e2-0']);
  });

  it('keeps a newer ask open when the turn waits for tasks', async () => {
    const { planner, chat, open } = world([ask('escalate-1', 'First?', '2026-01-01T00:00:01.000Z')]);
    jest.spyOn(planner, 'askAbout').mockImplementation(async () => {
      await chat.appendEntry('child', ask('escalate-2', 'Newer?', '2026-01-01T00:00:02.000Z'));
      return { decision: 'Wait for it.', waitFor: [{ id: 'b', reason: 'needs b' }] } as never;
    });

    await turn(planner);

    expect(await open()).toEqual(['escalate-2']);
  });

  it('gives a delivery that names only closed asks to no ask', async () => {
    const { planner, resume, submit, chats } = world([ask('escalate-1', 'Which one?', AT)]);

    await expect(planner.deliver(part, 'The person answered: x', ['no such ask'])).resolves.toBe('sent');

    expect(resume).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(chats.get('child')).toHaveLength(1);
  });

  it('counts a delivery for the asks it names that are still open', async () => {
    const { planner, open, resume } = world([
      ask('escalate-1', 'First?', '2026-01-01T00:00:01.000Z'),
      ask('escalate-2', 'Second?', '2026-01-01T00:00:02.000Z'),
    ]);

    await planner.deliver(part, 'The person answered: x', ['Second?', 'escalate-9']);

    expect(await open()).toEqual(['escalate-1']);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  describe('an answer from above to a research part with recorded questions', () => {
    const research = (status: string): RunEntity => ({ ...part, currentStep: 'research', status });

    it.each([
      ['waiting', 'The person answered: x', 1],
      ['waiting', 'x', 1],
      ['stopped', 'The person answered: x', 0],
      ['stopped', 'The planner decided: x', 0],
      ['failed', 'The person answered: x', 0],
    ])('with the part %s and the text %j submits %d answer command', async (status, text, submits) => {
      const { planner, submit, written } = world([]);
      written.questions = renderQuestions(['Which?']);

      await planner.deliver(research(status), text, ['Which?']);

      expect(submit).toHaveBeenCalledTimes(submits);
    });

    it('submits no answer command when a planner turn ends after a person stopped the part', async () => {
      const { planner, submit, written } = world([]);
      written.questions = renderQuestions(['Which?']);
      jest.spyOn(planner, 'askAbout').mockResolvedValue({ decision: 'Use a cursor.' });

      const result = await planner.answer(opened, research('stopped'), { id: 'a' } as never, '');

      expect(result).toMatchObject({ given: { decision: 'Use a cursor.' }, open: ['Which?'] });
      expect(submit).not.toHaveBeenCalled();
    });
  });

  it('raises no error when the command refuses a planner answer whose questions closed meanwhile', async () => {
    const { planner, submit } = world([]);
    submit.mockRejectedValue(closedRefusal());
    const research: RunEntity = { ...part, currentStep: 'research' };

    await expect(
      planner.submitAnswer(research, [{ kind: 'question', id: 'Which?', body: 'x' }], 'planner', 'key'),
    ).resolves.toBeUndefined();
    submit.mockRejectedValue(new Error('boom'));
    await expect(planner.submitAnswer(research, [], 'planner', 'key')).rejects.toThrow('boom');
  });
});

describe('an answer with a wait for tasks on the real database', () => {
  const AT = '2026-01-01T00:00:00.000Z';
  const escalation: PlanChatEntry = {
    key: 'escalate-1',
    role: 'planner',
    kind: 'escalation',
    from: 'implement',
    text: 'Which one?',
    at: AT,
    state: 'pending',
  };

  async function part() {
    const db = await repositoryDatabase();
    const runs = db.app.get(RunRepository);
    const documents = db.app.get(DocumentRepository);
    const chat = db.app.get(PlanChatStore);
    const epic = await runs.openWaiting('EPIC-1', '/target');
    const child = await runs.openSubtask('EPIC-1-a', epic.id, 'a', epic.startedBy, epic.agents);
    await runs.change(child.key, (row) => {
      row.currentStep = 'implement';
      row.status = 'waiting';
    });
    await chat.appendEntry(child.key, escalation);
    const planner = new SubtaskPlannerAnswer(
      documents,
      { submit: jest.fn() } as never,
      { resume: jest.fn() } as never,
      { chat, clock: db.clock } as unknown as PlanConversation,
      runs,
    );
    const answered: StarterAnswerResult = { decision: 'Wait for b.', waitFor: [{ id: 'b', what: 'the api' }] };
    jest.spyOn(planner, 'askAbout').mockResolvedValue(answered);
    const state = async () => ({
      open: asksForStarter(await chat.read(child.key)).length,
      answer: (await chat.read(child.key)).entries.some((entry) => entry.kind === 'answer'),
      needs: await documents.latestBody(child.key, 'needs'),
      wait: (await runs.findRun(child.key))?.stateReason ?? null,
    });
    const run = () => planner.answer({ run: epic, startedAt: AT } as never, child, { id: 'a' } as never, '');
    return { db, chat, state, run };
  }

  it('stores the answer, then the needs and the wait for them, and only then closes the question', async () => {
    const h = await part();
    try {
      await h.run();

      expect(await h.state()).toMatchObject({ open: 0, answer: true, needs: expect.stringContaining('- b: the api') });
      expect((await h.state()).wait).toContain('SUBTASK_WAITING');
    } finally {
      await h.db.close();
    }
  });

  it('never leaves the question closed with no wait for the tasks, whichever write the server stops after', async () => {
    const h = await part();
    try {
      jest.spyOn(h.chat, 'markTaken').mockRejectedValueOnce(new Error('stopped'));
      await expect(h.run()).rejects.toThrow('stopped');

      // The answer and the wait stand, and the question is still open: no pass reads it as answered without the wait.
      const stopped = await h.state();
      expect(stopped).toMatchObject({ open: 1, answer: true });
      expect(stopped.wait).toContain('SUBTASK_WAITING');

      await h.run();
      expect(await h.state()).toMatchObject({ open: 0, answer: true });
    } finally {
      await h.db.close();
    }
  });
});
