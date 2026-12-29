import type { Clock } from '../../core/clock';
import type { PlanChatEntry, PlanChatWait } from '../../contract/backlog/plan-chat';
import type { AgentRunResult } from '../../agent/run/result';
import { ModelHostUnavailable } from '../../steps/shared/limits/model-host-unavailable';
import type { RunEntity } from '../../history/entities';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { RunRepository } from '../../history/runs/run.repository';
import type { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import type { CommandService } from '../commands/command.service';
import { PlannerOwnTurn } from './own-turn';
import { PlannerTurns } from './turns';
import { HeldTurn } from './stops/held-turn';
import type { QuestionPassOn } from './question-pass-on';
import { asksForStarter } from '../../steps/shared/starters/starter-asks';
import type { StartGate } from '../commands/start-gate';
import type { Subtask } from '../../contract/steps/subtask';
import type { DocumentRepository } from '../../history/documents/document.repository';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import type { RepositoryAccess } from '../../steps/shared/git-work/repository-access';
import type { RepositoryDocs } from '../../steps/shared/subtasks/repository-docs';
import { EpicChanges } from './epic-changes';

const AT = '2026-01-01T00:00:00.000Z';

/** No driver holds the run. */
const idle = async (): Promise<boolean> => false;

const message = (key: string, text: string): PlanChatEntry => ({
  key,
  role: 'person',
  text,
  at: AT,
  state: 'pending',
});

/** The run's chat as a list: the same pending, append and take the store has. */
function fakeChat(entries: PlanChatEntry[]) {
  return {
    entries,
    read: async () => ({ entries, revisions: [] }),
    pending: async () => entries.filter((entry) => entry.role === 'person' && entry.state === 'pending'),
    appendEntry: async (_key: string, entry: PlanChatEntry) => {
      entries.push(entry);
    },
    markTaken: async (_key: string, keys: readonly string[]) => {
      for (const entry of entries) {
        if (!keys.includes(entry.key)) continue;
        entry.state = 'taken';
        delete entry.wait;
      }
    },
    wait: async (_key: string, keys: readonly string[], wait: PlanChatWait | null) => {
      for (const entry of entries) {
        if (entry.state !== 'pending' || !keys.includes(entry.key)) continue;
        if (wait) entry.wait = { ...wait, since: entry.wait?.since ?? wait.since };
        else delete entry.wait;
      }
    },
  };
}

/** The host did not answer; its next try is a fixed time. */
const outage = (): ModelHostUnavailable =>
  new ModelHostUnavailable({ host: 'the model host', detail: 'HTTP 503' }, {
    finishedAt: AT,
  } as unknown as AgentRunResult);

const part = (id: string, status: Subtask['status'], depends: string[] = []): Subtask => ({
  id,
  title: `Task ${id}`,
  description: `Does ${id}`,
  depends,
  files: [`${id}.ts`],
  proof: `${id}.spec.ts`,
  status,
});

/** An epic with a part running and a part that waits for it. */
const EPIC_PARTS = [part('a', 'running'), part('b', 'waiting', ['a'])];

/** The epic changes over a list of stored documents: the parts of the epic and what it stores. */
function fakeEpicChanges(gate: Pick<StartGate, 'resume'>, tasks: Subtask[]) {
  const bodies = new Map<string, string>([
    [ARTIFACTS.subtasks.kind, ARTIFACTS.subtasks.format(tasks)],
    [ARTIFACTS.contract.kind, '- api (owner a): the api\n'],
  ]);
  const changes = new EpicChanges(
    {
      latestBody: async (_key: string, kind: string) => bodies.get(kind) ?? null,
      putDocument: async (_run: RunEntity, kind: string, body: string) => {
        bodies.set(kind, body);
      },
    } as unknown as DocumentRepository,
    { ofRun: async () => new Map() } as unknown as RepositoryDocs,
    gate as StartGate,
    { childLines: async () => [] } as unknown as RunRepository,
    { readOnlyAmong: async () => [] } as unknown as RepositoryAccess,
  );
  const stored = () => ARTIFACTS.plannerChanges.parse(bodies.get(ARTIFACTS.plannerChanges.kind) ?? '[]');
  return { changes, stored };
}

function setup(options: {
  parts?: Subtask[];
  messages?: PlanChatEntry[];
  reply?: unknown;
  visit?: 'none' | 'refused' | 'outage';
  stopped?: boolean;
  submit?: () => Promise<unknown>;
  run?: Partial<RunEntity>;
}) {
  const chat = fakeChat(options.messages ?? [message('message-1', 'please go on')]);
  const turns = new PlannerTurns();
  const escalated = jest.spyOn(turns, 'escalate').mockResolvedValue();
  const free: boolean[] = [];
  const submit = jest.fn(async () => {
    // The command goes after the turn ended: a turn of the run can begin now.
    turns.offer('run-1', { id: 'next', at: AT, text: '' });
    free.push(turns.begin('run-1') !== null);
    turns.end('run-1');
    return options.submit ? options.submit() : {};
  });
  const visit = jest.fn(async () => {
    if (options.visit === 'outage') throw outage();
    return options.visit === 'none'
      ? null
      : options.visit === 'refused'
        ? { refused: new Error('door says no') }
        : { value: options.reply ?? { reply: 'Done.' } };
  });
  const run = { key: 'run-1', status: 'waiting', stateReason: null, ...options.run } as unknown as RunEntity;
  const release = jest.fn(async () => run);
  const clock = { iso: () => AT, now: () => new Date(AT) } as unknown as Clock;
  const resume = jest.fn(async () => (options.stopped ? ('stopped' as const) : ('accepted' as const)));
  const gate = { stopped: async () => options.stopped ?? false, resume };
  const { changes, stored } = fakeEpicChanges(gate, options.parts ?? EPIC_PARTS);
  const own = new PlannerOwnTurn(
    turns,
    { visit } as unknown as PlanConversation,
    chat as unknown as PlanChatStore,
    { findRun: async () => run, release } as unknown as RunRepository,
    { submit } as unknown as CommandService,
    clock,
    gate as unknown as StartGate,
    changes,
  );
  return { own, chat, turns, visit, submit, escalated, free, release, options, resume, stored };
}

describe('PlannerOwnTurn', () => {
  it('ends with no visit when no message waits', async () => {
    const { own, visit, submit } = setup({ messages: [] });
    await own.take('run-1', idle);
    expect(visit).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it('takes the messages and writes the reply when it only answers, and starts a session the run has none of', async () => {
    const { own, chat, visit, submit } = setup({ messages: [message('message-1', 'a'), message('message-2', 'b')] });
    await own.take('run-1', idle);
    expect(chat.entries.map((entry) => [entry.key, entry.state])).toEqual([
      ['message-1', 'taken'],
      ['message-2', 'taken'],
      [`reply-${AT}`, 'taken'],
    ]);
    expect(chat.entries[2]).toMatchObject({ role: 'planner', text: 'Done.' });
    expect(submit).not.toHaveBeenCalled();
    const args = visit.mock.calls[0] as unknown[];
    expect(args[4]).toEqual(['a', 'b']);
    expect(args.slice(5)).toEqual([{ by: 'person' }, true, 'answer-person']);
  });

  describe('an epic whose parts started', () => {
    const epic = { epicAt: AT, parentRunId: null };
    const unlink = { id: 'b', reason: 'It needs nothing of a', depends: [] };

    it('stores the change of the reply once, in one visit, and wakes the epic with the key of the message', async () => {
      const { own, chat, visit, submit, resume, stored } = setup({
        run: epic,
        reply: { reply: 'Done.', changeTask: [unlink] },
      });
      await own.take('run-1', idle);
      expect(visit).toHaveBeenCalledTimes(1);
      expect(stored()).toHaveLength(1);
      expect(stored()[0]).toMatchObject({ key: 'message-1', source: 'The planner answered the person' });
      expect(resume).toHaveBeenCalledWith({ key: 'run-1' }, { by: 'machine', event: 'planner-change-run-1-message-1' });
      expect(submit).not.toHaveBeenCalled();
      expect(chat.entries[0].state).toBe('taken');
    });

    it('stores the change of a stopped epic, starts nothing and says it stays stopped', async () => {
      const { own, chat, submit, stored } = setup({
        run: epic,
        stopped: true,
        reply: { reply: 'Done.', changeTask: [unlink] },
      });
      await own.take('run-1', idle);
      expect(stored()).toHaveLength(1);
      expect(submit).not.toHaveBeenCalled();
      expect(chat.entries.at(-1)?.text).toBe('Done.\n\nThe run stays stopped. Resume starts it.');
    });

    it("sends no machine resume when the reply's own resume starts the run", async () => {
      const { own, resume, submit, stored } = setup({
        run: epic,
        reply: { reply: 'Going on.', resume: true, changeTask: [unlink] },
      });
      await own.take('run-1', idle);
      expect(stored()).toHaveLength(1);
      expect(submit).toHaveBeenCalledWith('resume', 'run-1', { by: 'person' }, expect.anything());
      expect(resume).not.toHaveBeenCalled();
    });

    it('asks again, in the same visit, for an action the one apply refuses, and stores nothing for a reply with none', async () => {
      const { own, visit, resume, stored } = setup({ run: epic });
      await own.take('run-1', idle);
      const check = (visit.mock.calls[0] as unknown as [unknown, unknown, unknown, (value: unknown) => string[]])[3];
      expect(check({ reply: 'x', dropTask: [{ id: 'a', reason: 'Gone' }] })[0]).toContain('a has started');
      expect(check({ reply: 'x', changeTask: [unlink] })).toEqual([]);
      expect(stored()).toEqual([]);
      expect(resume).not.toHaveBeenCalled();
    });
  });

  it('says in the reply that a stopped run stays stopped', async () => {
    const { own, chat } = setup({ stopped: true });
    await own.take('run-1', idle);
    expect(chat.entries.at(-1)?.text).toBe('Done.\n\nThe run stays stopped. Resume starts it.');
  });

  it('resumes as the person after its turn ended, and leaves the messages pending for the resumed run', async () => {
    const { own, chat, submit, free } = setup({ reply: { reply: 'Going on.', resume: true } });
    await own.take('run-1', idle);
    expect(submit).toHaveBeenCalledWith('resume', 'run-1', { by: 'person' }, { idempotencyKey: 'resume-message-1' });
    expect(free).toEqual([true]);
    expect(chat.entries[0].state).toBe('pending');
    expect(chat.entries[1]).toMatchObject({ key: `reply-${AT}`, text: 'Going on.' });
  });

  it('sends no resume when a drive took the run while the turn ran, and leaves the messages to that drive', async () => {
    const { own, chat, submit } = setup({ reply: { reply: 'Going on.', resume: true } });
    const busy = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    await own.take('run-1', busy);
    expect(submit).not.toHaveBeenCalled();
    expect(chat.entries[0].state).toBe('pending');
    expect(chat.entries.some((entry) => entry.text.includes('was refused'))).toBe(false);
  });

  it('replays from the step with its instruction as the prompt, and takes the messages', async () => {
    const { own, chat, submit, free } = setup({
      reply: { reply: 'Again.', replay: { step: 'implement', instruction: 'Fix the flag.' } },
    });
    await own.take('run-1', idle);
    expect(submit).toHaveBeenCalledWith(
      'replay',
      'run-1',
      { step: 'implement', prompt: 'Fix the flag.', by: 'person' },
      { idempotencyKey: 'replay-message-1' },
    );
    expect(free).toEqual([true]);
    expect(chat.entries[0].state).toBe('taken');
  });

  it('escalates what the planner cannot settle, writes it as pending for the person and sends no command', async () => {
    const { own, chat, escalated, submit } = setup({ reply: { reply: 'Not mine.', escalate: 'Which database?' } });
    await own.take('run-1', idle);
    const escalation = chat.entries.find((entry) => entry.kind === 'escalation');
    expect(escalation).toMatchObject({
      key: 'escalate-message-1',
      role: 'planner',
      state: 'pending',
      text: 'Which database?',
    });
    expect(escalated).toHaveBeenCalledWith(expect.objectContaining({ key: 'run-1' }), escalation);
    expect(chat.entries[0].state).toBe('taken');
    expect(submit).not.toHaveBeenCalled();
  });

  it("hands a subtask's escalation up as its implement's hand-up, which its parent's planner finds", async () => {
    const { own, chat, escalated } = setup({
      reply: { reply: 'Not mine.', escalate: 'Which database?' },
      run: { parentRunId: 4 },
    });
    await own.take('run-1', idle);
    expect(asksForStarter({ entries: chat.entries })).toMatchObject([
      { key: 'handback-implement-message-1-0', text: 'Which database?', from: 'implement' },
    ]);
    expect(chat.entries[0].state).toBe('taken');
    expect(escalated).not.toHaveBeenCalled();
  });

  it('writes a refused command as one line that says why, and takes the messages', async () => {
    const { own, chat } = setup({
      reply: { reply: 'Going on.', resume: true },
      submit: () => Promise.reject(new Error('run-1 is already running')),
    });
    await own.take('run-1', idle);
    expect(chat.entries[0].state).toBe('taken');
    expect(chat.entries.at(-1)).toMatchObject({
      key: 'refused-resume-message-1',
      role: 'planner',
      state: 'taken',
      text: 'The resume was refused: run-1 is already running',
    });
  });

  it('takes the messages when the planner gives no usable reply or its start is refused', async () => {
    for (const visit of ['none', 'refused'] as const) {
      const { own, chat, submit } = setup({ visit });
      await own.take('run-1', idle);
      expect(chat.entries).toEqual([expect.objectContaining({ key: 'message-1', state: 'taken' })]);
      expect(submit).not.toHaveBeenCalled();
    }
  });

  it('takes messages recorded in a row once: the second take finds none pending', async () => {
    const { own, visit } = setup({});
    await Promise.all([own.take('run-1', idle), own.take('run-1', idle)]);
    expect(visit).toHaveBeenCalledTimes(1);
  });

  it('leaves the messages a resume handed over to the resumed run when a second take waited behind it', async () => {
    let started = false;
    const { own, chat, visit } = setup({
      reply: { reply: 'Going on.', resume: true },
      submit: async () => {
        started = true;
        return {};
      },
    });
    const busy = async (): Promise<boolean> => started;
    await Promise.all([own.take('run-1', busy), own.take('run-1', busy)]);
    expect(visit).toHaveBeenCalledTimes(1);
    expect(chat.entries[0].state).toBe('pending');
  });

  describe('when the model host does not answer', () => {
    const retryAt = (): string => outage().retryAt;
    const waiting = (since: string, at: string): PlanChatWait => ({
      on: 'model-host',
      since,
      message: 'the model host did not answer: HTTP 503',
      retryAt: at,
    });

    it('keeps a stopped run stopped: the wait is stored, the messages stay pending, no line is written', async () => {
      const { own, chat, release, submit } = setup({ visit: 'outage', stopped: true });
      await own.take('run-1', idle);
      expect(chat.entries).toEqual([
        expect.objectContaining({ key: 'message-1', state: 'pending', wait: waiting(AT, retryAt()) }),
      ]);
      expect(release).not.toHaveBeenCalled();
      expect(submit).not.toHaveBeenCalled();
    });

    it("stores the host's words only, with no time in them", async () => {
      const { own, chat } = setup({ visit: 'outage', stopped: true });
      await own.take('run-1', idle);
      expect(chat.entries[0].wait?.message).toBe('the model host did not answer: HTTP 503');
    });

    it('clears the wait when the reply fails with another error', async () => {
      const first = { ...message('message-1', 'a'), wait: waiting(AT, retryAt()) };
      const { own, chat, visit } = setup({ messages: [first] });
      visit.mockRejectedValueOnce(new Error('boom'));
      await expect(own.take('run-1', idle)).rejects.toThrow('boom');
      expect(chat.entries[0].wait).toBeUndefined();
    });

    it('ends a run that is not stopped in the host wait with the next try, the messages pending', async () => {
      const { own, chat, release } = setup({ visit: 'outage' });
      await own.take('run-1', idle);
      expect(release).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          status: 'waiting',
          reason: { code: 'HOST_UNAVAILABLE', message: outage().message, retryAt: retryAt() },
        }),
      );
      expect(chat.entries).toEqual([expect.objectContaining({ key: 'message-1', state: 'pending' })]);
      expect(chat.entries[0].wait).toBeUndefined();
    });

    it('replaces the next try of a later outage and keeps since', async () => {
      const first = {
        ...message('message-1', 'a'),
        wait: waiting('2025-12-31T00:00:00.000Z', '2025-12-31T00:05:00.000Z'),
      };
      const { own, chat } = setup({ visit: 'outage', stopped: true, messages: [first] });
      await own.take('run-1', idle);
      expect(chat.entries[0].wait).toEqual(waiting('2025-12-31T00:00:00.000Z', retryAt()));
    });

    it('clears the wait when an answer-only reply takes the messages', async () => {
      const first = { ...message('message-1', 'a'), wait: waiting(AT, retryAt()) };
      const { own, chat } = setup({ messages: [first] });
      await own.take('run-1', idle);
      expect(chat.entries[0]).toMatchObject({ state: 'taken' });
      expect(chat.entries[0].wait).toBeUndefined();
    });

    it('clears the wait of the messages a resume reply leaves pending', async () => {
      const first = { ...message('message-1', 'a'), wait: waiting(AT, retryAt()) };
      const { own, chat } = setup({ messages: [first], reply: { reply: 'Going on.', resume: true } });
      await own.take('run-1', idle);
      expect(chat.entries[0].state).toBe('pending');
      expect(chat.entries[0].wait).toBeUndefined();
    });

    it('returns at once for a take whose outage key is in flight', async () => {
      const first = { ...message('message-1', 'a'), wait: waiting(AT, retryAt()) };
      const { own, visit } = setup({ messages: [first] });
      const key = `host-message-1-${retryAt()}`;
      await Promise.all([own.take('run-1', idle, key), own.take('run-1', idle, key)]);
      expect(visit).toHaveBeenCalledTimes(1);
    });

    it('does nothing when the stored wait no longer names the outage', async () => {
      const first = { ...message('message-1', 'a'), wait: waiting(AT, retryAt()) };
      const { own, visit, chat } = setup({ messages: [first] });
      await own.take('run-1', idle, 'host-message-1-2020-01-01T00:00:00.000Z');
      expect(visit).not.toHaveBeenCalled();
      expect(chat.entries[0].state).toBe('pending');
    });
  });

  describe('taking the stop of its own run', () => {
    /** A failed run that holds its own stop in its chat, with the real held turn and turns over fake boundaries. */
    function stopSetup(visit: () => Promise<unknown>) {
      const stop: PlanChatEntry = {
        key: `stop:run-1:${AT}`,
        role: 'planner',
        kind: 'stop',
        link: 'run-1',
        text: 'Run run-1 cannot go on at implement (STALLED).',
        at: AT,
        state: 'pending',
      };
      const chat = fakeChat([stop]);
      const failed = {
        id: 'run-1',
        key: 'run-1',
        status: 'failed',
        state: 'failed',
        stateReason: null,
        currentStep: 'implement',
        parentRunId: null,
        endedAt: AT,
      } as unknown as RunEntity;
      const runs = { findRun: async () => failed } as unknown as RunRepository;
      const submit = jest.fn(async () => ({}));
      const clock = { iso: () => AT, now: () => new Date(AT) } as unknown as Clock;
      const conversation = { visit: jest.fn(visit) } as unknown as PlanConversation;
      const held = new HeldTurn(
        chat as unknown as PlanChatStore,
        conversation,
        clock,
        runs,
        { submit } as unknown as CommandService,
        {
          passStop: jest.fn(),
        } as unknown as QuestionPassOn,
        {} as unknown as EpicChanges,
      );
      const turns = new PlannerTurns(
        chat as unknown as PlanChatStore,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        held,
      );
      const own = new PlannerOwnTurn(
        turns,
        conversation,
        chat as unknown as PlanChatStore,
        runs,
        { submit } as unknown as CommandService,
        clock,
        { stopped: async () => false } as unknown as StartGate,
        {} as unknown as EpicChanges,
      );
      return { own, stop, submit };
    }

    it("takes the run's own pending stop through the held turn and resumes the run", async () => {
      const { own, stop, submit } = stopSetup(async () => ({ value: { reply: 'Resuming.', resume: true } }));
      await own.takeStop('run-1');
      expect(submit).toHaveBeenCalledWith(
        'resume',
        'run-1',
        { by: 'planner', level: 0 },
        {
          idempotencyKey: `resume-${stop.key}`,
        },
      );
      expect(stop.state).toBe('taken');
    });

    it('leaves the stop pending with the host wait and its next try after a model outage', async () => {
      const { own, stop, submit } = stopSetup(async () => {
        throw outage();
      });
      await own.takeStop('run-1');
      expect(submit).not.toHaveBeenCalled();
      expect(stop.state).toBe('pending');
      expect(stop.wait).toMatchObject({ on: 'model-host' });
    });
  });
});
