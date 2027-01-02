import type { RunEntity } from '../../history/entities';
import type { PipelineResult } from '../../core/errors/pipeline-result';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { REASON } from '../../contract/states/run-state';
import { StartRefused } from '../../steps/shared/agent-start/start-refused';
import { asksForStarter } from '../../steps/shared/starters/starter-asks';
import { asksParentReason } from '../../steps/shared/starters/starter-exchange';
import { closeSkippedQuestions } from './skipped-questions';
import { PlannerTurns } from './turns';
import { asked, message, question, sameInput, turn } from './turns.spec-helpers';
import type { PlanReplyResult } from '../../agent-result/definitions/plan/reply';
import { backgroundWork } from '../../core/runtime/background-work';

describe('PlannerTurns', () => {
  it('starts one turn at a time per run and the next one only after the first ends', () => {
    const turns = new PlannerTurns();
    turns.offer('run-1', turn('a', '2026-01-01T00:00:00.000Z'));
    turns.offer('run-1', turn('b', '2026-01-01T00:00:01.000Z'));
    expect(turns.begin('run-1')?.id).toBe('a');
    expect(turns.replying('run-1')).toBe(true);
    expect(turns.begin('run-1')).toBeNull();
    turns.end('run-1');
    expect(turns.replying('run-1')).toBe(false);
    expect(turns.begin('run-1')?.id).toBe('b');
  });

  it('orders the turns of a run by the time of their entries, not by when they were offered', () => {
    const turns = new PlannerTurns();
    turns.offer('run-1', turn('late', '2026-01-01T00:00:05.000Z'));
    turns.offer('run-1', turn('early', '2026-01-01T00:00:01.000Z'));
    turns.offer('run-1', turn('same-as-late', '2026-01-01T00:00:05.000Z'));
    expect(turns.pending('run-1').map((held) => held.id)).toEqual(['early', 'late', 'same-as-late']);
  });

  it('holds a turn that is offered again once, also while it runs', () => {
    const turns = new PlannerTurns();
    turns.offer('run-1', turn('a', '2026-01-01T00:00:00.000Z'));
    turns.offer('run-1', turn('a', '2026-01-01T00:00:00.000Z'));
    expect(turns.pending('run-1')).toHaveLength(1);
    turns.begin('run-1');
    turns.offer('run-1', turn('a', '2026-01-01T00:00:00.000Z'));
    expect(turns.pending('run-1')).toEqual([]);
  });

  it('runs a turn started through exclusive only after the turn that runs, in the order they asked', async () => {
    const turns = new PlannerTurns();
    const order: string[] = [];
    turns.offer('run-1', turn('a', '2026-01-01T00:00:00.000Z'));
    turns.begin('run-1');
    const first = turns.exclusive('run-1', turn('b', '2026-01-01T00:00:01.000Z'), () => {
      order.push('b');
      return Promise.resolve('first');
    });
    const second = turns.exclusive('run-1', turn('c', '2026-01-01T00:00:02.000Z'), () => {
      order.push('c');
      return Promise.resolve('second');
    });
    const other = await turns.exclusive('run-2', turn('d', '2026-01-01T00:00:00.000Z'), () => Promise.resolve('free'));
    expect(other).toBe('free');
    expect(order).toEqual([]);
    expect(turns.replying('run-1')).toBe(true);

    turns.end('run-1');

    expect([await first, await second]).toEqual(['first', 'second']);
    expect(order).toEqual(['b', 'c']);
    expect(turns.replying('run-1')).toBe(false);
  });

  it('keeps the runs apart', () => {
    const turns = new PlannerTurns();
    turns.offer('run-1', turn('a', '2026-01-01T00:00:00.000Z'));
    turns.offer('run-2', turn('b', '2026-01-01T00:00:00.000Z'));
    expect(turns.begin('run-1')?.id).toBe('a');
    expect(turns.begin('run-2')?.id).toBe('b');
    expect(turns.begin('run-3')).toBeNull();
  });
});

const ok: PipelineResult = { exitCode: 0, message: 'plan done' };

/** The turns of a run whose plan chat holds `pending` and whose plan decision is `decision`. */
function amending(pending: PlanChatEntry[], decision: 'approve' | null) {
  const left = [...pending];
  const chat = { pending: () => Promise.resolve([...left]) } as unknown as PlanChatStore;
  const body = JSON.stringify({ plan: { name: '', overview: '', items: ['a'], decision } });
  const documents = {
    latestBody: (_key: string, kind: string) => Promise.resolve(kind === 'planner_changes' ? '[]' : body),
  } as unknown as DocumentRepository;
  return { turns: new PlannerTurns(chat, documents), take: () => left.splice(0) };
}

describe('PlannerTurns.takesMessages', () => {
  const run = (split: boolean, currentStep: string, parent = false) =>
    ({ split, currentStep, workspace: 'ready', parentRunId: parent ? 7 : null }) as unknown as RunEntity;

  it('takes the message of a run after implement started, split or not', () => {
    const { turns } = amending([], null);
    expect(turns.takesMessages(run(true, 'implement'))).toBe(true);
    expect(turns.takesMessages(run(false, 'checks'))).toBe(true);
  });

  it('does not take it before implement', () => {
    const { turns } = amending([], null);
    expect(turns.takesMessages(run(true, 'plan'))).toBe(false);
    expect(turns.takesMessages(run(true, 'plan', true))).toBe(false);
  });

  it("takes a running subtask's amend turn once its implement started", () => {
    const { turns } = amending([], null);
    expect(turns.takesMessages(run(true, 'implement', true))).toBe(true);
  });
});

describe('PlannerTurns taking a turn', () => {
  it('runs the visit for the messages that wait and tells whether the plan changed', async () => {
    const kept = amending([message('a', '2026-01-01T00:00:00.000Z')], 'approve');
    expect(await kept.turns.take('run-1', async () => (kept.take(), ok), new Set())).toBe('kept');
    const changed = amending([message('a', '2026-01-01T00:00:00.000Z')], null);
    expect(await changed.turns.take('run-1', async () => (changed.take(), ok), new Set())).toBe('changed');
    expect(changed.turns.replying('run-1')).toBe(false);
  });

  it('tells a change when the visit stored a change of the parts and left the plan approved', async () => {
    const left = [message('a', '2026-01-01T00:00:00.000Z')];
    let stored = '[]';
    const approved = JSON.stringify({ plan: { name: '', overview: '', items: ['a'], decision: 'approve' } });
    const chat = { pending: () => Promise.resolve([...left]) } as unknown as PlanChatStore;
    const documents = {
      latestBody: (_key: string, kind: string) => Promise.resolve(kind === 'planner_changes' ? stored : approved),
    } as unknown as DocumentRepository;
    const turns = new PlannerTurns(chat, documents);

    const outcome = await turns.take(
      'run-1',
      async () => {
        left.splice(0);
        stored = '[{"key":"a","at":"t","source":"s","answer":{"decision":"d"}}]';
        return ok;
      },
      new Set(),
    );

    expect(outcome).toBe('changed');
  });

  it('does nothing when no message waits', async () => {
    const { turns } = amending([], 'approve');
    expect(await turns.take('run-1', () => Promise.reject(new Error('must not run')), new Set())).toBe('none');
  });

  it('takes one turn at a time: a second take while the visit runs waits, then ends kept without its visit', async () => {
    const { turns, take } = amending([message('a', '2026-01-01T00:00:00.000Z')], 'approve');
    let release: () => void = () => undefined;
    let started: () => void = () => undefined;
    const visitStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const first = turns.take(
      'run-1',
      () =>
        new Promise<PipelineResult>((resolve) => {
          release = () => {
            take();
            resolve(ok);
          };
          started();
        }),
      new Set(),
    );
    await visitStarted;
    expect(turns.replying('run-1')).toBe(true);
    const second = turns.take('run-1', () => Promise.reject(new Error('must not run')), new Set());
    release();
    expect(await first).toBe('kept');
    expect(await second).toBe('kept');
    expect(turns.replying('run-1')).toBe(false);
  });

  it('waits for the turn that runs, then takes the messages', async () => {
    const { turns, take } = amending([message('a', '2026-01-01T00:00:00.000Z')], 'approve');
    turns.begin('run-1');
    const taking = turns.take('run-1', async () => (take(), ok), new Set());
    turns.end('run-1');
    expect(await taking).toBe('kept');
  });

  it('ends kept without a visit when the turn that ran before took the messages, and declines nothing', async () => {
    const { turns, take } = amending([message('a', '2026-01-01T00:00:00.000Z')], 'approve');
    const declined = new Set<string>();
    turns.begin('run-1');
    const taking = turns.take('run-1', () => Promise.reject(new Error('must not run')), declined);
    take();
    turns.end('run-1');
    expect(await taking).toBe('kept');
    expect([...declined]).toEqual([]);
  });

  it('keeps a message pending when the planner gave no usable reply, and does not ask for it again in the same drive', async () => {
    const { turns } = amending([message('a', '2026-01-01T00:00:00.000Z')], 'approve');
    const declined = new Set<string>();
    const failed: PipelineResult = { exitCode: 1, message: 'plan failed' };
    expect(await turns.take('run-1', () => Promise.resolve(failed), declined)).toBe('none');
    expect([...declined]).toEqual(['a']);
    expect(await turns.take('run-1', () => Promise.reject(new Error('must not run')), declined)).toBe('none');
    expect(turns.pending('run-1')).toEqual([]);
  });
});

describe('PlannerTurns background passes', () => {
  it('waits for a pass that is still running when the module closes', async () => {
    const turns = new PlannerTurns();
    const ended: string[] = [];
    let finish: () => void = () => undefined;
    turns.background(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            ended.push('pass');
            resolve();
          };
        }),
    );
    const closing = turns.onModuleDestroy().then(() => ended.push('closed'));
    await Promise.resolve();
    expect(ended).toEqual([]);
    finish();
    await closing;
    expect(ended).toEqual(['pass', 'closed']);
  });

  it('does not let a failed pass break the close', async () => {
    const turns = new PlannerTurns();
    turns.background(() => Promise.reject(new Error('host down')));
    await expect(turns.onModuleDestroy()).resolves.toBeUndefined();
  });

  it('names the module while a pass runs, and the register waits for the pass a running pass queues', async () => {
    const turns = new PlannerTurns();
    const ended: string[] = [];
    let finishFirst: () => void = () => undefined;
    turns.background(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = () => {
            ended.push('first');
            turns.background(async () => {
              await Promise.resolve();
              ended.push('second');
            });
            resolve();
          };
        }),
    );
    expect(backgroundWork.left()).toContain('PlannerTurns');
    const waited = backgroundWork.settled().then(() => ended.push('settled'));
    finishFirst();
    await waited;
    expect(ended).toEqual(['first', 'second', 'settled']);
  });
});

describe('PlannerTurns answering a step question', () => {
  const implementing = { currentStep: 'implement', workspace: 'ready', parentRunId: null } as RunEntity;

  it('puts a question and a message in the order they came, and leaves out what was declined', async () => {
    const { turns } = asked(
      [question('ask-1', '2026-01-01T00:00:05.000Z'), message('message-1', '2026-01-01T00:00:01.000Z')],
      null,
    );
    expect(await turns.next(implementing, new Set())).toBe('message');
    expect(await turns.next(implementing, new Set(['message-1']))).toBe('question');
    expect(await turns.next(implementing, new Set(['message-1', 'ask-1']))).toBeNull();
    const earlier = asked(
      [question('ask-1', '2026-01-01T00:00:00.000Z'), message('message-1', '2026-01-01T00:00:01.000Z')],
      null,
    );
    expect(await earlier.turns.next(implementing, new Set())).toBe('question');
  });

  it('records the planner answer for the step that asked and takes the question', async () => {
    const { turns, held, prompts } = asked([question('ask-1', '2026-01-01T00:00:05.000Z')], {
      reply: 'Cursor, as in the brief.',
    });
    const declined = new Set<string>();

    expect(await turns.answer('run-1', declined)).toBe(true);

    expect(held.find((entry) => entry.kind === 'answer')).toMatchObject({
      key: 'answer-ask-1',
      from: 'implement',
      role: 'planner',
      text: 'Cursor, as in the brief.',
      state: 'pending',
    });
    expect(held.find((entry) => entry.key === 'ask-1')?.state).toBe('taken');
    expect(prompts[0]).toContain('The implement step asks:\nKeep the cursor or the page number?');
    expect(prompts[0]).toContain('escalate');
    expect(prompts[0]).not.toContain('- plan (array');
    expect(await turns.hasQuestion('run-1')).toBe(false);
    expect(turns.replying('run-1')).toBe(false);
  });

  it('waits for the turn that runs, then answers the question and declines nothing', async () => {
    const { turns, held, prompts } = asked([question('ask-1', '2026-01-01T00:00:05.000Z')], {
      reply: 'Cursor, as in the brief.',
    });
    const declined = new Set<string>();
    turns.begin('run-1');
    const answering = turns.answer('run-1', declined);
    turns.end('run-1');

    expect(await answering).toBe(true);
    expect(held.find((entry) => entry.key === 'ask-1')?.state).toBe('taken');
    expect(prompts).toHaveLength(1);
    expect([...declined]).toEqual([]);
  });

  it('ends with no visit when the turn that ran before answered the question, and declines nothing', async () => {
    const { turns, chat, prompts } = asked([question('ask-1', '2026-01-01T00:00:05.000Z')], {
      reply: 'Cursor, as in the brief.',
    });
    const declined = new Set<string>();
    turns.begin('run-1');
    const answering = turns.answer('run-1', declined);
    await chat.markTaken('run-1', ['ask-1']);
    turns.end('run-1');

    expect(await answering).toBe(false);
    expect(prompts).toHaveLength(0);
    expect([...declined]).toEqual([]);
  });

  it('writes an escalated question for the person and leaves the run waiting for the answer', async () => {
    const { turns, held, stored, released } = asked([question('ask-1', '2026-01-01T00:00:05.000Z')], {
      reply: 'This is a product decision.',
      escalate: 'Which pagination do you want?',
    });
    const declined = new Set<string>();

    expect(await turns.answer('run-1', declined)).toBe(false);

    const line = 'implement asks: Which pagination do you want? (asked 2026-01-01T00:01:00.000Z)';
    expect(held.some((entry) => entry.kind === 'answer')).toBe(false);
    expect(held.find((entry) => entry.key === 'ask-1')?.state).toBe('taken');
    expect(held.find((entry) => entry.key === 'escalate-ask-1')).toMatchObject({
      kind: 'escalation',
      from: 'implement',
      text: 'Which pagination do you want?',
      state: 'pending',
    });
    expect(stored.questions).toBe(`- ${line}\n`);
    expect(JSON.parse(stored.question_parts)[0].parts.decide).toBe('Which pagination do you want?');
    expect(released).toEqual([{ status: 'waiting', facts: { needsAnswers: true } }]);
    expect(await turns.hasQuestion('run-1')).toBe(true);
    expect(await turns.next(implementing, new Set())).toBeNull();
  });

  it('leaves the escalated question of a backlog run with the backlog planner, which holds it', async () => {
    const { turns, held, released } = asked(
      [question('ask-1', '2026-01-01T00:00:05.000Z')],
      { reply: 'Not mine to decide.', escalate: 'Which pagination do you want?' },
      {},
      {},
      {},
      { facts: async () => ({ needsAnswers: false, asksPlanner: true }) },
    );

    expect(await turns.answer('run-1', new Set())).toBe(false);

    expect(held.find((entry) => entry.key === 'escalate-ask-1')?.state).toBe('pending');
    expect(released).toEqual([{ status: 'waiting', facts: { needsAnswers: false, asksPlanner: true } }]);
  });

  describe("a subtask's implement question", () => {
    const subtask = { ...implementing, parentRunId: 4 } as RunEntity;

    it('is taken by its own planner, which answers it as for any run', async () => {
      const { turns, held } = asked([question('ask-1', '2026-01-01T00:00:05.000Z')], { reply: 'Cursor.' }, {}, subtask);
      expect(await turns.next(subtask, new Set())).toBe('question');

      expect(await turns.answer('run-1', new Set())).toBe(true);

      expect(held.find((entry) => entry.kind === 'answer')).toMatchObject({ from: 'implement', text: 'Cursor.' });
    });

    it('leaves what its planner escalates pending for the parent, and never asks a person', async () => {
      const { turns, held, stored, released } = asked(
        [question('ask-1', '2026-01-01T00:00:05.000Z')],
        { reply: 'Not mine to decide.', escalate: 'Which pagination do you want?' },
        {},
        subtask,
      );

      expect(await turns.answer('run-1', new Set())).toBe(false);

      expect(stored.questions).toBeUndefined();
      expect(stored.question_parts).toBeUndefined();
      expect(asksForStarter({ entries: held }).map((entry) => entry.text)).toEqual(['Which pagination do you want?']);
      expect(released).toEqual([
        { status: 'waiting', reason: { code: 'ASKS_PLANNER', message: 'implement asks the planner of the parent' } },
      ]);
      expect(await turns.hasQuestion('run-1')).toBe(true);
      expect(await turns.next(subtask, new Set())).toBeNull();
    });
  });

  describe('a question the door refuses for the same input', () => {
    const answeredBefore = (): PlanChatEntry[] => [
      { ...question('ask-0', '2026-01-01T00:00:01.000Z'), state: 'taken' },
      {
        key: 'answer-ask-0',
        role: 'planner',
        kind: 'answer',
        from: 'implement',
        text: 'Cursor, as in the brief.',
        at: '2026-01-01T00:00:02.000Z',
        state: 'taken',
      },
    ];

    it("takes the question and escalates it, with the planner's earlier answer, for the person", async () => {
      const { turns, held, stored, released } = asked(
        [...answeredBefore(), question('ask-1', '2026-01-01T00:00:05.000Z')],
        sameInput,
      );
      const declined = new Set<string>();

      expect(await turns.answer('run-1', declined)).toBe(false);

      expect(held.find((entry) => entry.key === 'ask-1')?.state).toBe('taken');
      expect(held.find((entry) => entry.key === 'escalate-ask-1')).toMatchObject({
        kind: 'escalation',
        from: 'implement',
        state: 'pending',
        text: 'Keep the cursor or the page number?',
      });
      expect(stored.questions).toBe(
        '- implement asks: Keep the cursor or the page number? (asked 2026-01-01T00:01:00.000Z)\n',
      );
      expect(JSON.parse(stored.question_parts)[0].parts.sides).toEqual([
        { who: 'planner', text: 'Cursor, as in the brief.' },
      ]);
      expect(released).toEqual([{ status: 'waiting', facts: { needsAnswers: true } }]);
      expect(await turns.next(implementing, new Set())).toBeNull();
    });

    it("leaves a part of an epic's escalation pending for the parent's planner, with the asks-parent wait", async () => {
      const { turns, held, released } = asked(
        [question('ask-1', '2026-01-01T00:00:05.000Z')],
        sameInput,
        {},
        { parentRunId: 4 },
      );

      expect(await turns.answer('run-1', new Set())).toBe(false);

      expect(held.find((entry) => entry.key === 'escalate-ask-1')?.state).toBe('pending');
      expect(released).toEqual([
        { status: 'waiting', reason: { code: REASON.asksPlanner, message: asksParentReason('implement') } },
      ]);
    });

    it('leaves the question pending with no escalation when the door refuses the turn for the spend limit', async () => {
      const limit = { refused: StartRefused.limit("The planner's turn is over the spend limit") };
      const { turns, held, stored, released } = asked([question('ask-1', '2026-01-01T00:00:05.000Z')], limit);

      expect(await turns.answer('run-1', new Set())).toBe(false);

      expect(held.map((entry) => [entry.key, entry.state])).toEqual([['ask-1', 'pending']]);
      expect(stored.questions).toBeUndefined();
      expect(released).toEqual([]);
    });
  });

  it('keeps the question when the planner gave no usable answer', async () => {
    const { turns, held } = asked([question('ask-1', '2026-01-01T00:00:05.000Z')], null);
    const declined = new Set<string>();

    expect(await turns.answer('run-1', declined)).toBe(false);

    expect(held.filter((entry) => entry.kind !== 'question')).toEqual([]);
    expect([...declined]).toEqual(['ask-1']);
    expect(turns.replying('run-1')).toBe(false);
  });
});

/** A stop the planner of the run holds, for the run `link`, as the planner's plan chat keeps it. */
const stop = (key: string, at: string): PlanChatEntry => ({
  key,
  role: 'planner',
  kind: 'stop',
  link: 'part-1',
  text: `text of ${key}`,
  at,
  state: 'pending',
});

/** A held turn that gives `reply` for each stop, and takes the stop when it gives one, as the real one does. */
function holderOf(reply: PlanReplyResult | null) {
  return {
    ask: jest.fn(async (_key: string, entry: PlanChatEntry) => {
      if (reply) entry.state = 'taken';
      return reply;
    }),
    act: jest.fn(async () => undefined),
  };
}

describe('PlannerTurns holding a stop', () => {
  const implementing = { currentStep: 'implement', workspace: 'ready', parentRunId: null } as RunEntity;

  it('returns stop for a pending stop, oldest first against a message and a question, and leaves out a declined one', async () => {
    const { turns } = asked(
      [
        question('ask-1', '2026-01-01T00:00:05.000Z'),
        stop('stop-1', '2026-01-01T00:00:03.000Z'),
        message('message-1', '2026-01-01T00:00:01.000Z'),
      ],
      null,
      {},
      {},
      holderOf({ reply: 'Resuming.', resume: true }),
    );
    expect(await turns.next(implementing, new Set())).toBe('message');
    expect(await turns.next(implementing, new Set(['message-1']))).toBe('stop');
    expect(await turns.next(implementing, new Set(['message-1', 'stop-1']))).toBe('question');
  });

  it('acts on the oldest stop, one at a time, and passes over a stop it could not act on', async () => {
    const holder = holderOf({ reply: 'Resuming.', resume: true });
    const { turns } = asked(
      [stop('stop-2', '2026-01-01T00:00:05.000Z'), stop('stop-1', '2026-01-01T00:00:01.000Z')],
      null,
      {},
      {},
      holder,
    );
    const declined = new Set<string>();
    expect(await turns.hold('run-1', declined)).toBe(true);
    expect(holder.ask.mock.calls[0]).toMatchObject(['run-1', { key: 'stop-1' }]);
    expect(holder.act).toHaveBeenCalledWith('run-1', expect.objectContaining({ key: 'stop-1' }), {
      reply: 'Resuming.',
      resume: true,
    });
    expect(await turns.hold('run-1', declined)).toBe(true);
    expect(holder.ask.mock.calls[1]).toMatchObject(['run-1', { key: 'stop-2' }]);
    expect(await turns.hold('run-1', declined)).toBe(false);
  });

  it('leaves a stop with no usable reply pending, declined for this drive, and acts on nothing', async () => {
    const holder = holderOf(null);
    const { turns } = asked([stop('stop-1', '2026-01-01T00:00:01.000Z')], null, {}, {}, holder);
    const declined = new Set<string>();
    expect(await turns.hold('run-1', declined)).toBe(false);
    expect(holder.act).not.toHaveBeenCalled();
    expect(await turns.next(implementing, declined)).toBeNull();
  });

  it('declines a stop when no held turn is there, so a drive does not ask for it again', async () => {
    const chat = { read: async () => ({ entries: [stop('stop-1', '2026-01-01T00:00:01.000Z')], revisions: [] }) };
    const turns = new PlannerTurns(chat as unknown as PlanChatStore);
    const declined = new Set<string>();
    expect(await turns.hold('run-1', declined)).toBe(false);
    expect(declined.has('stop-1')).toBe(true);
  });

  it('does not ask for a stop while another turn of the run runs', async () => {
    const holder = holderOf({ reply: 'Done.' });
    const { turns } = asked([stop('stop-1', '2026-01-01T00:00:01.000Z')], null, {}, {}, holder);
    turns.offer('run-1', { id: 'other', at: '2026-01-01T00:00:00.000Z', text: '' });
    turns.begin('run-1');
    expect(await turns.hold('run-1', new Set())).toBe(false);
    expect(holder.ask).not.toHaveBeenCalled();
  });
});

describe('PlannerTurns raising an escalation the planner wrote', () => {
  const written = (): PlanChatEntry => ({
    key: 'escalate-message-1',
    role: 'planner',
    kind: 'escalation',
    text: 'Which pagination do you want?',
    at: '2026-01-01T00:01:00.000Z',
    state: 'pending',
  });

  it('puts it into the questions of a run without a parent once, and releases the run for the answer', async () => {
    const { turns, stored, released } = asked([written()], null, {}, { parentRunId: null });
    const run = { key: 'run-1', parentRunId: null } as RunEntity;

    expect(await turns.raise(run)).toBe(true);

    expect(stored.questions).toContain('Which pagination do you want?');
    expect(JSON.parse(stored.question_parts)[0].parts.entry).toBe('escalate-message-1');
    expect(released).toEqual([{ status: 'waiting', facts: { needsAnswers: true } }]);
    expect(await turns.raise(run)).toBe(false);
  });

  it('does not put again an escalation the person answered, which the planner reads in its turn', async () => {
    const line = 'implement asks: Which pagination do you want? (asked 2026-01-01T00:01:00.000Z)';
    const { turns, stored, held } = asked([{ ...written(), from: 'implement' }], null, {
      answers: `question: ${line}\nanswer: Cursor\n`,
    });

    expect(await turns.raise({ key: 'run-1', parentRunId: null } as RunEntity)).toBe(false);

    expect(stored.questions).toBeUndefined();
    expect(held.find((entry) => entry.key === 'escalate-message-1')?.state).toBe('pending');
  });

  it("leaves a subtask's escalation to the planner of its parent", async () => {
    const { turns, stored } = asked([written()], null);

    expect(await turns.raise({ key: 'run-1', parentRunId: 7 } as RunEntity)).toBe(false);

    expect(stored.questions).toBeUndefined();
  });

  it('raises nothing for an escalation a skip closed', async () => {
    const { turns, stored, chat, documents } = asked([written()], null, {}, { parentRunId: null });
    const run = { id: 1, key: 'run-1', parentRunId: null } as RunEntity;

    await closeSkippedQuestions({ documents, chat }, run, 'this task was skipped');

    expect(await turns.raise(run)).toBe(false);
    expect(stored.questions).toBeUndefined();
  });

  it('writes nothing when no escalation waits', async () => {
    const { turns, stored } = asked([], null);

    expect(await turns.raise({ key: 'run-1', parentRunId: null } as RunEntity)).toBe(false);

    expect(stored.questions).toBeUndefined();
  });
});
