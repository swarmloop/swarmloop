import type { RunEntity } from '../../history/entities';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { answered } from '../../steps/shared/questions/answers';
import { asked, message, question, sameInput, turn } from './turns.spec-helpers';

describe('PlannerTurns settling an answered question', () => {
  const implementing = { currentStep: 'implement', workspace: 'ready', parentRunId: null } as RunEntity;

  describe('the answer of the person to an escalated question', () => {
    const escalate = (): PlanChatEntry => ({
      key: 'escalate-ask-1',
      role: 'planner',
      kind: 'escalation',
      from: 'implement',
      text: 'Which pagination do you want?',
      at: '2026-01-01T00:01:00.000Z',
      state: 'pending',
    });
    const line = 'implement asks: Which pagination do you want? (asked 2026-01-01T00:01:00.000Z)';
    const open = (answer: string): Record<string, string> => ({
      questions: `- ${line}\n`,
      answers: `question: ${line}\nanswer: ${answer}\n`,
    });

    it('is a turn once the line is answered, in the order of the entries, and not before', async () => {
      const waiting = asked([escalate()], null, { questions: `- ${line}\n` });
      expect(await waiting.turns.next(implementing, new Set())).toBeNull();
      const given = asked([escalate(), message('message-1', '2026-01-01T00:02:00.000Z')], null, open('Cursor'));
      expect(await given.turns.next(implementing, new Set())).toBe('answer');
      expect(await given.turns.next(implementing, new Set(['escalate-ask-1']))).toBe('message');
    });

    it('is read by the planner, handed to the step that asked, and closes the question', async () => {
      const { turns, held, prompts, stored } = asked(
        [{ ...question('ask-1', '2026-01-01T00:00:05.000Z'), state: 'taken' }, escalate()],
        { reply: 'Use the cursor, the person decided.' },
        open('Cursor'),
      );
      const declined = new Set<string>();

      expect(await turns.settle('run-1', declined)).toBe(true);

      expect(prompts[0]).toContain('The implement step had asked:\nKeep the cursor or the page number?');
      expect(prompts[0]).toContain('The answer, headed with who decided it:\nCursor');
      expect(held.find((entry) => entry.kind === 'answer')).toMatchObject({
        key: 'answer-ask-1',
        from: 'implement',
        text: 'Use the cursor, the person decided.',
        state: 'pending',
      });
      expect(held.find((entry) => entry.key === 'escalate-ask-1')?.state).toBe('taken');
      expect(stored.questions).toBe('');
      expect(await turns.hasQuestion('run-1')).toBe(false);
      expect([...declined]).toEqual([]);
    });

    it("leaves no pending entry when the question was a person's message, which no step reads", async () => {
      const text = 'Which pagination do you want?';
      const asking = { ...escalate(), key: 'escalate-message-1' };
      delete asking.from;
      const line = `a step asks: ${text} (asked 2026-01-01T00:01:00.000Z)`;
      const { turns, held, stored } = asked(
        [{ ...message('message-1', '2026-01-01T00:00:01.000Z'), state: 'taken' }, asking],
        { reply: 'Cursor then.' },
        { questions: `- ${line}\n`, answers: `question: ${line}\nanswer: Cursor\n` },
      );

      expect(await turns.settle('run-1', new Set())).toBe(true);

      expect(held.find((entry) => entry.kind === 'answer')).toMatchObject({ key: 'answer-message-1', state: 'taken' });
      expect(held.filter((entry) => entry.state === 'pending')).toEqual([]);
      expect(stored.questions).toBe('');
    });

    it("records the person's answer to a picture approval, which has no question entry, under the escalation's words", async () => {
      const text = 'Do you approve the picture of home? Answer OK, or say what to change.';
      const approval: PlanChatEntry = { ...escalate(), key: 'escalate-up-1', from: 'plan', text };
      const asking = `plan asks: ${text} (asked 2026-01-01T00:01:00.000Z)`;
      const { turns, held, prompts } = asked(
        [approval],
        { reply: 'The person approved.' },
        {
          questions: `- ${asking}\n`,
          answers: `question: ${asking}\nanswer: OK\n`,
        },
      );

      expect(await turns.settle('run-1', new Set())).toBe(true);

      expect(prompts[0]).toContain(`The plan step had asked:\n${text}`);
      expect(held.filter((entry) => entry.kind === 'question')).toEqual([]);
      expect(held.find((entry) => entry.kind === 'answer')).toMatchObject({ key: 'answer-up-1', from: 'plan' });
    });

    it('waits for the turn that runs, then reads the answer, and declines nothing', async () => {
      const { turns, held } = asked(
        [{ ...question('ask-1', '2026-01-01T00:00:05.000Z'), state: 'taken' }, escalate()],
        { reply: 'Use the cursor, the person decided.' },
        open('Cursor'),
      );
      const declined = new Set<string>();
      turns.begin('run-1');
      const settling = turns.settle('run-1', declined);
      turns.end('run-1');

      expect(await settling).toBe(true);
      expect(held.find((entry) => entry.key === 'escalate-ask-1')?.state).toBe('taken');
      expect([...declined]).toEqual([]);
    });

    it('ends with no visit when the turn that ran before settled the escalation, and declines nothing', async () => {
      const { turns, chat, prompts, held } = asked(
        [{ ...question('ask-1', '2026-01-01T00:00:05.000Z'), state: 'taken' }, escalate()],
        { reply: 'Use the cursor, the person decided.' },
        open('Cursor'),
      );
      const declined = new Set<string>();
      let finish!: () => void;
      const gate = new Promise<void>((resolve) => (finish = resolve));
      // The running turn takes the escalation only after settle has read it, so settle waits behind a turn that took it.
      const running = turns.exclusive('run-1', turn('running', '2026-01-01T00:00:00.000Z'), async () => {
        await gate;
        await chat.markTaken('run-1', ['escalate-ask-1']);
      });
      const settling = turns.settle('run-1', declined);
      finish();
      await running;

      expect(await settling).toBe(false);
      expect(held.find((entry) => entry.key === 'escalate-ask-1')?.state).toBe('taken');
      expect(prompts).toHaveLength(0);
      expect([...declined]).toEqual([]);
    });

    it('keeps the escalation, writes nothing and declines it when the door refuses reading the answer', async () => {
      const { turns, held } = asked([escalate()], { refused: new Error('same') }, open('Cursor'));
      const declined = new Set<string>();

      expect(await turns.settle('run-1', declined)).toBe(false);

      expect(held.map((entry) => [entry.key, entry.state])).toEqual([['escalate-ask-1', 'pending']]);
      expect([...declined]).toEqual(['escalate-ask-1']);
    });

    it('stays when the planner gave no usable reply, and is not asked again in the same drive', async () => {
      const { turns, held } = asked([escalate()], null, open('Cursor'));
      const declined = new Set<string>();

      expect(await turns.settle('run-1', declined)).toBe(false);

      expect(held.find((entry) => entry.key === 'escalate-ask-1')?.state).toBe('pending');
      expect(await turns.hasQuestion('run-1')).toBe(true);
      expect(await turns.next(implementing, declined)).toBeNull();
    });
  });

  it("hands the person's earlier answer to the step: the planner reads it for the step that asked", async () => {
    const stored: Record<string, string> = {
      [ARTIFACTS.answeredQuestions.kind]: JSON.stringify([
        {
          asker: 'implement',
          decide: 'Keep the cursor or the page number?',
          answer: 'Page, as the person said.',
          at: '2026-01-01T00:00:00.000Z',
        },
      ]),
    };
    const first = asked([question('ask-1', '2026-01-01T00:00:05.000Z')], sameInput, stored);

    expect(await first.turns.answer('run-1', new Set())).toBe(false);
    expect(first.held.find((entry) => entry.key === 'escalate-ask-1')?.state).toBe('pending');
    expect(answered(stored[ARTIFACTS.answers.kind])).toEqual(
      new Map([
        [
          'implement asks: Keep the cursor or the page number? (asked 2026-01-01T00:01:00.000Z)',
          'Page, as the person said.',
        ],
      ]),
    );
    expect(JSON.parse(stored[ARTIFACTS.answeredQuestions.kind])).toEqual([
      {
        asker: 'implement',
        decide: 'Keep the cursor or the page number?',
        answer: 'Page, as the person said.',
        at: '2026-01-01T00:00:00.000Z',
      },
    ]);
    expect(await first.turns.next(implementing, new Set())).toBe('answer');

    const second = asked([...first.held], { reply: 'Page, the person decided.' }, stored);
    expect(await second.turns.settle('run-1', new Set())).toBe(true);
    expect(second.held.find((entry) => entry.kind === 'answer')).toMatchObject({
      key: 'answer-ask-1',
      from: 'implement',
      text: 'Page, the person decided.',
    });
    expect(second.held.find((entry) => entry.key === 'escalate-ask-1')?.state).toBe('taken');
  });
});
