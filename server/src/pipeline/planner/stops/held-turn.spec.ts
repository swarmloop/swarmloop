import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import type { RunEntity } from '../../../history/entities';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { Clock } from '../../../core/clock';
import type { PlanConversation } from '../../../steps/shared/planning/plan-conversation';
import { plannerCoreSection } from '../../../steps/shared/planning/planner-core';
import type { CommandService } from '../../commands/command.service';
import type { QuestionPassOn } from '../question-pass-on';
import { HeldTurn, pendingStops, pendingStopsOf } from './held-turn';

const EARLIEST = '2025-12-31T23:50:00.000Z';
const EARLIER = '2025-12-31T23:55:00.000Z';
const AT = '2026-01-01T00:00:00.000Z';
const LATER = '2026-01-01T00:05:00.000Z';

/** A stop the run's planner holds: the stop of `link`, written in the chat of the epic or of the run itself. */
const stop = (key: string, link = 'part-1', at = AT): PlanChatEntry => ({
  key,
  role: 'planner',
  kind: 'stop',
  link,
  text: 'Run part-1 cannot go on at implement (STALLED): the checks failed twice.',
  at,
  state: 'pending',
});

/** The plan chat as a list: the same read, append and take the store has. */
function fakeChat(entries: PlanChatEntry[]) {
  return {
    entries,
    read: async () => ({ entries, revisions: [] }),
    appendEntry: async (_key: string, entry: PlanChatEntry) => {
      entries.push(entry);
    },
    markTaken: async (_key: string, keys: readonly string[]) => {
      for (const entry of entries) if (keys.includes(entry.key)) entry.state = 'taken';
    },
  };
}

/** A run that is failed, so the planner holds it, and ended at `endedAt`; `state` other than failed is a run the planner no longer holds. */
const run = (key: string, state = 'failed', endedAt = AT) =>
  ({
    id: key,
    key,
    taskId: `task-of-${key}`,
    state,
    stateReason: null,
    status: 'failed',
    currentStep: 'implement',
    endedAt,
  }) as unknown as RunEntity;

function setup(options: {
  reply?: unknown;
  visit?: 'none' | 'refused';
  submit?: () => Promise<unknown>;
  state?: string;
  /** The stamp of the event the run is in now; the stop written at AT is the run's current stop by default. */
  event?: string;
}) {
  const entries = [stop(`stop:part-1:${AT}`)];
  const chat = fakeChat(entries);
  const runs = new Map([
    ['part-1', run('part-1', options.state, options.event)],
    ['epic-1', run('epic-1', 'waiting')],
  ]);
  const visit = jest.fn(async () => {
    if (options.visit === 'none') return null;
    if (options.visit === 'refused') return { refused: new Error('door says no') };
    return { value: options.reply ?? { reply: 'Done.' } };
  });
  const submit = jest.fn(options.submit ?? (async () => ({})));
  const passStop = jest.fn(async () => undefined);
  const held = new HeldTurn(
    chat as unknown as PlanChatStore,
    { visit } as unknown as PlanConversation,
    { iso: () => AT, now: () => new Date(AT) } as unknown as Clock,
    { findRun: async (key: string) => runs.get(key) ?? null } as unknown as RunRepository,
    { submit } as unknown as CommandService,
    { passStop } as unknown as QuestionPassOn,
  );
  return { held, entries, visit, submit, passStop, stopEntry: entries[0] };
}

/** The reply's text of a stop turn, read as the planner's chat shows it. */
const replyOf = (text: string) => ({ reply: text });

describe('pendingStops', () => {
  it('returns only the pending planner stops, oldest first', () => {
    const later = stop('stop:part-2:visit-2', 'part-2', LATER);
    const earlier = stop('stop:part-1:visit-1');
    const taken = { ...stop('stop:part-3:visit-3', 'part-3'), state: 'taken' as const };
    const person = { ...stop('stop:part-4:visit-4'), role: 'person' as const };
    const chat = fakeChat([later, taken, person, earlier]);
    return pendingStops(chat as unknown as PlanChatStore, 'epic-1').then((found) =>
      expect(found.map((entry) => entry.key)).toEqual(['stop:part-1:visit-1', 'stop:part-2:visit-2']),
    );
  });

  it('gives the same stops from a chat that was read already', async () => {
    const later = stop('stop:part-2:visit-2', 'part-2', LATER);
    const earlier = stop('stop:part-1:visit-1');
    const taken = { ...stop('stop:part-3:visit-3', 'part-3'), state: 'taken' as const };
    const person = { ...stop('stop:part-4:visit-4'), role: 'person' as const };
    const entries = [later, taken, person, earlier];
    const chat = fakeChat(entries);
    expect(pendingStopsOf({ entries })).toEqual(await pendingStops(chat as unknown as PlanChatStore, 'epic-1'));
    expect(pendingStopsOf({ entries }).map((entry) => entry.key)).toEqual([earlier.key, later.key]);
  });
});

describe('HeldTurn', () => {
  it('turns a pending stop entry into a visit whose prompt holds the facts and the section on holding a stop', async () => {
    const { held, visit, stopEntry } = setup({ reply: replyOf('Resuming.') });
    await held.ask('epic-1', stopEntry);
    const prompt = (visit.mock.calls[0] as unknown[])[1] as (received: null) => string;
    const text = prompt(null);
    expect(text).toContain(stopEntry.text);
    expect(text).toContain(plannerCoreSection('Hold a stop'));
  });

  it('sends a resume and a replay to the held run as a planner start, keyed by the stop entry', async () => {
    const resume = setup({ reply: { reply: 'On it.', resume: true } });
    await resume.held.act('epic-1', resume.stopEntry, { reply: 'On it.', resume: true });
    expect(resume.submit).toHaveBeenCalledWith(
      'resume',
      'part-1',
      { by: 'planner', level: 0 },
      {
        idempotencyKey: `resume-${resume.stopEntry.key}`,
      },
    );

    const replay = setup({});
    const reply = { reply: 'Again.', replay: { step: 'implement', instruction: 'Fix the test file.' } };
    await replay.held.act('epic-1', replay.stopEntry, reply);
    expect(replay.submit).toHaveBeenCalledWith(
      'replay',
      'part-1',
      { by: 'planner', level: 0, step: 'implement', prompt: 'Fix the test file.' },
      { idempotencyKey: `replay-${replay.stopEntry.key}` },
    );
  });

  it("sends a skip of the part to the epic with the held run's task id, not the id the reply names", async () => {
    const { held, submit, stopEntry } = setup({});
    await held.act('epic-1', stopEntry, { reply: 'Not needed.', skip: 'some-other-task' });
    expect(submit).toHaveBeenCalledWith(
      'skip',
      'epic-1',
      { taskId: 'task-of-part-1' },
      {
        idempotencyKey: `skip-${stopEntry.key}`,
      },
    );
  });

  it('asks a skip that names another task again, and its prompt names the task id of the run', async () => {
    const { held, visit, stopEntry } = setup({});
    await held.ask('epic-1', stopEntry);
    const [, prompt, , check] = visit.mock.calls[0] as unknown as [
      unknown,
      (received: null) => string,
      unknown,
      (value: unknown) => string[],
    ];
    expect(prompt(null)).toContain('Its task id: task-of-part-1.');
    expect(check({ reply: 'x', skip: 'some-other-task' })).toEqual([
      'skip: name the task id of this run, task-of-part-1',
    ]);
    expect(check({ reply: 'x', skip: 'task-of-part-1' })).toEqual([]);
  });

  it('passes the run on through passStop with the planner line, and sends nothing for a passOn', async () => {
    const { held, submit, passStop, stopEntry } = setup({});
    await held.act('epic-1', stopEntry, { reply: 'Yours.', passOn: 'Only you can spend.' });
    expect(passStop).toHaveBeenCalledWith('part-1', 'Only you can spend.');
    expect(submit).not.toHaveBeenCalled();
  });

  it('turns tasks alone into a replay from plan on the epic, whose prompt lists each task', async () => {
    const { held, submit, stopEntry } = setup({});
    const tasks = [
      {
        id: 'fix-flaky',
        title: 'Fix the flaky test',
        depends: [],
        files: ['a.ts'],
        proof: 'a.spec.ts',
        description: 'Seeds it.',
      },
    ];
    await held.act('epic-1', stopEntry, { reply: 'Added.', tasks });
    const [command, target, payload] = submit.mock.calls[0] as unknown as [string, string, Record<string, unknown>];
    expect([command, target]).toEqual(['replay', 'epic-1']);
    expect(payload).toMatchObject({ by: 'planner', level: 0, step: 'plan' });
    expect(String(payload.prompt)).toEqual(expect.stringContaining('fix-flaky'));
    expect(String(payload.prompt)).toEqual(expect.stringContaining('a.spec.ts'));
  });

  it('passes the run on with the refusal in its line when the command is refused', async () => {
    const { held, passStop, stopEntry } = setup({
      submit: async () => {
        throw new Error('part-1 is already running');
      },
    });
    await held.act('epic-1', stopEntry, { reply: 'On it.', resume: true });
    expect(passStop).toHaveBeenCalledWith('part-1', "The planner's resume was refused: part-1 is already running");
  });

  it('passes the run on instead of a third resume that ends the same way, and resumes while fewer ends match', async () => {
    const ends = { endRun: 'part-1', endStep: 'implement', endCode: 'STALLED', endHeads: 'web=abc' };
    const earlier = (key: string, link = 'part-1') => ({ ...stop(key, link), state: 'taken' as const, ends });

    const fewer = setup({});
    fewer.stopEntry.ends = ends;
    fewer.entries.push(earlier('stop:part-1:earlier-1'), earlier('stop:part-2:earlier-1', 'part-2'));
    await fewer.held.act('epic-1', fewer.stopEntry, { reply: 'On it.', resume: true });
    expect(fewer.submit).toHaveBeenCalledTimes(1);
    expect(fewer.passStop).not.toHaveBeenCalled();

    const third = setup({});
    third.stopEntry.ends = ends;
    third.entries.push(earlier('stop:part-1:earlier-1'), earlier('stop:part-1:earlier-2'));
    await third.held.act('epic-1', third.stopEntry, {
      reply: 'Again.',
      replay: { step: 'implement', instruction: 'x' },
    });
    expect(third.submit).not.toHaveBeenCalled();
    expect(third.passStop).toHaveBeenCalledWith(
      'part-1',
      "part-1 ended the same way a third time on the same tree (implement, STALLED): the planner's replay is not sent again, so the run is passed on to you",
    );
  });

  it('passes the run on at the third end of the same way when its stops sit before any visit', async () => {
    const ends = { endRun: 'part-1', endStep: 'implement', endCode: 'STALLED', endHeads: 'web=abc' };
    const before = (key: string) => ({ ...stop(key), state: 'taken' as const, ends });
    const { held, submit, passStop, entries, stopEntry } = setup({});
    stopEntry.ends = ends;
    entries.push(before(`stop:part-1:${EARLIER}`), before(`stop:part-1:${EARLIEST}`));

    await held.act('epic-1', stopEntry, { reply: 'Again.', resume: true });

    expect(submit).not.toHaveBeenCalled();
    expect(passStop).toHaveBeenCalledWith('part-1', expect.stringContaining('ended the same way a third time'));
  });

  it('takes a stop whose run is no longer held, with no visit', async () => {
    const { held, visit, entries, stopEntry } = setup({ state: 'done' });
    expect(await held.ask('epic-1', stopEntry)).toBeNull();
    expect(visit).not.toHaveBeenCalled();
    expect(entries[0].state).toBe('taken');
  });

  it('takes a stop of an earlier wait with no visit, when the run is in a later wait of its own', async () => {
    const { held, visit, entries, stopEntry } = setup({ event: LATER });
    expect(await held.ask('epic-1', stopEntry)).toBeNull();
    expect(visit).not.toHaveBeenCalled();
    expect(entries[0].state).toBe('taken');
  });

  it('passes the run on with what was tried when the planner gives no usable action', async () => {
    const { held, entries, passStop, stopEntry } = setup({ visit: 'none' });
    expect(await held.ask('epic-1', stopEntry)).toBeNull();
    expect(entries[0].state).toBe('taken');
    expect(passStop).toHaveBeenCalledWith('part-1', expect.stringContaining('gave no usable one'));
  });

  it('leaves the stop pending when the door refuses the planner turn, so the turn pass takes it to the chain', async () => {
    const { held, entries, passStop, stopEntry } = setup({ visit: 'refused' });
    expect(await held.ask('epic-1', stopEntry)).toBeNull();
    expect(entries[0].state).toBe('pending');
    expect(passStop).not.toHaveBeenCalled();
  });

  it('asks a reply with no action again: its check refuses it until it gives one', async () => {
    const { held, visit, stopEntry } = setup({});
    await held.ask('epic-1', stopEntry);
    const check = (visit.mock.calls[0] as unknown[])[3] as (value: unknown) => string[];
    expect(check({ reply: 'Only words.' })).toEqual(['resume, replay, skip, passOn or tasks: give one action']);
    expect(check({ reply: 'On it.', resume: true })).toEqual([]);
  });
});
