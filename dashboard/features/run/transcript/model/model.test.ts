import { describe, expect, it } from 'vitest';
import type { StepEvent, StepEventBody } from '@contract/steps/step-events';
import { localTime } from '../../../../lib/format/format';
import { interruptionSentence } from '@contract/states/interruption';
import { foldActions } from './action-rows';
import { commandEvents, stepEvent } from '../../../../test/fixtures/step-events';
import { actorOf, problemSummary, groupByActor, groupByAttempt, issueLinks, sideOf } from './model';

const agent = {
  runtime: 'claude',
  model: 'opus',
  mode: 'agent',
  tools: 'write' as const,
  timeLimitMs: 1000,
  session: 'fresh' as const,
};
const launch = { runtime: 'claude', model: 'opus', tools: 'write' as const, chatId: null, resumed: false };

const bodies: [StepEventBody, 'left' | 'right'][] = [
  [{ kind: 'input.received', name: 'plan', inputKind: 'plan', documentId: 1, summary: 'a plan' }, 'right'],
  [{ kind: 'issue.opened', issueId: 'i-1', source: 'review', title: 'a bug' }, 'left'],
  [{ kind: 'handoff.received', handoffId: 4, issueIds: ['i-1'] }, 'right'],
  [{ kind: 'handoff.sent', handoffId: 1, targetStep: 'implement', artifactKinds: [], issueIds: [] }, 'left'],
  [{ kind: 'handoff.sent', handoffId: 2, targetStep: 'commit', artifactKinds: [], issueIds: [] }, 'left'],
  [{ kind: 'handoff.sent', handoffId: 3, targetStep: null, artifactKinds: [], issueIds: [] }, 'left'],
  [{ kind: 'attempt.started', stepKind: 'agent', agent }, 'left'],
  [{ kind: 'attempt.finished', route: 'next', summary: 'ok' }, 'left'],
  [{ kind: 'attempt.interrupted', route: 'wait', summary: 'stopped' }, 'left'],
  [{ kind: 'http.call', method: 'GET', url: 'https://x.test', statusCode: 200, durationMs: 5 }, 'left'],
  [
    {
      kind: 'agent.effort_capped',
      model: 'm',
      level: 'high',
      wanted: 'max',
      text: 'm supports up to high; ran at high instead of max.',
    },
    'left',
  ],
  [{ kind: 'agent.limited', runtime: 'claude', text: 'Claude hit its usage limit.' }, 'left'],
  [{ kind: 'agent.loop_hint', command: 'npm test', errorLine: 'FAIL', count: 4 }, 'left'],
  [{ kind: 'agent.launched', ...launch }, 'left'],
  [{ kind: 'agent.finished', ...launch, killReason: null, tokensIn: 1, tokensOut: 2, usd: 0 }, 'left'],
  [{ kind: 'artifact.produced', artifactKind: 'plan', documentId: 2, summary: 'plan: 9 items' }, 'left'],
];

describe('sideOf', () => {
  it.each(bodies)('puts %j on its side', (body, side) => {
    expect(sideOf(stepEvent(1, body))).toBe(side);
  });

  it('puts a command on the left whoever ran it', () => {
    for (const event of commandEvents(1, 's', { executable: 'git' })) {
      expect(sideOf(event)).toBe('left');
    }
  });

  it('does not use the step that wrote the event', () => {
    const body: StepEventBody = {
      kind: 'handoff.sent',
      handoffId: 1,
      targetStep: 'implement',
      artifactKinds: [],
      issueIds: [],
    };
    expect(sideOf(stepEvent(1, body, { step: 'plan' }))).toBe('left');
    expect(sideOf(stepEvent(1, body, { step: 'implement' }))).toBe('left');
  });
});

describe('groupByAttempt', () => {
  const second = { attemptId: 'attempt-2' };
  const events: StepEvent[] = [
    stepEvent(6, { kind: 'attempt.started', stepKind: 'agent', agent: { ...agent, model: 'sonnet' } }, second),
    stepEvent(1, { kind: 'attempt.started', stepKind: 'agent', agent }),
    stepEvent(2, { kind: 'input.received', name: 'plan', inputKind: 'plan', documentId: 1, summary: 'a plan' }),
    ...commandEvents(3, 's1', { executable: 'git' }),
    stepEvent(5, { kind: 'attempt.finished', route: 'return', summary: 'tests failed' }),
    stepEvent(7, { kind: 'artifact.produced', artifactKind: 'diff', documentId: 4, summary: 'a diff' }, second),
  ];

  it('lists the attempts in order, each with its events in seq order', () => {
    const groups = groupByAttempt(events);

    expect(groups.map((group) => group.number)).toEqual([1, 2]);
    expect(groups.map((group) => group.items.map((item) => item.event.seq))).toEqual([[2, 3, 5], [7]]);
  });

  it('gives the reason and the runtime or model only when they changed', () => {
    const [first, next] = groupByAttempt(events);

    expect(first).toMatchObject({ why: 'first run', modelName: 'opus', outcome: 'Moved to return' });
    expect(next).toMatchObject({ why: 'run again', modelName: 'sonnet', outcome: null });
  });

  it('pairs a command with its end and reads the problem from it', () => {
    const [group] = groupByAttempt([
      ...commandEvents(1, 'a', { executable: 'ls' }),
      ...commandEvents(3, 'b', { executable: 'make', exitCode: 2, actor: 'server' }),
    ]);

    expect(group?.items.map((item) => item.end?.exitCode)).toEqual([0, 2]);
    expect(group?.items.map((item) => item.problem?.cause ?? null)).toEqual([null, 'exit code 2']);
  });

  it('reads a problem only from a server command that failed and was not an answer', () => {
    const problems = (...events: StepEvent[][]) =>
      groupByAttempt(events.flat()).flatMap((group) => group.items.map((item) => item.problem?.cause ?? null));

    expect(
      problems(
        commandEvents(1, 'a', { executable: 'make', exitCode: 1, actor: 'server' }),
        commandEvents(3, 'b', { executable: 'make', exitCode: 1, actor: 'server', answer: true }),
        commandEvents(5, 'c', { executable: 'make', exitCode: 1, actor: 'agent' }),
      ),
    ).toEqual(['exit code 1', null, null]);
  });

  it('finds a problem in a kill, an http error and an interrupted attempt', () => {
    const [group] = groupByAttempt([
      stepEvent(1, {
        kind: 'agent.finished',
        ...launch,
        killReason: 'time limit',
        tokensIn: 0,
        tokensOut: 0,
        usd: 0,
      }),
      stepEvent(2, { kind: 'http.call', method: 'GET', url: 'u', statusCode: 503, durationMs: 1 }),
      stepEvent(3, { kind: 'http.call', method: 'GET', url: 'u', statusCode: null, durationMs: 1 }),
      stepEvent(4, { kind: 'http.call', method: 'GET', url: 'u', statusCode: 200, durationMs: 1 }),
      stepEvent(5, { kind: 'attempt.interrupted', route: 'wait', summary: 'stopped' }),
    ]);

    expect(group?.items.map((item) => item.problem?.cause ?? null)).toEqual([
      'killed: time limit',
      'status 503',
      'no response',
      null,
      'stopped',
    ]);
  });

  it('shows a provider limit as a problem with the runtime, the local reset and the agent that took over', () => {
    const resetsAt = '2026-11-08T21:50:00.000Z';
    const [group] = groupByAttempt([
      stepEvent(1, {
        kind: 'agent.limited',
        runtime: 'claude',
        resetsAt,
        continuedWith: 'codex:gpt-6.1-sol',
        text: 'Claude hit its usage limit (resets 21:50 UTC). Continued with codex:gpt-6.1-sol.',
      }),
    ]);

    expect(group?.items[0]?.problem?.cause).toBe(
      `Claude hit its usage limit (resets ${localTime(resetsAt)}). Continued with codex:gpt-6.1-sol.`,
    );
  });

  it('shows a loop hint without a problem and the end of a loop as one', () => {
    const hint = { kind: 'agent.loop_hint', command: 'npm test', errorLine: 'FAIL a.spec', count: 4 } as const;
    const [group] = groupByAttempt([stepEvent(1, hint), stepEvent(2, { ...hint, count: 8, ended: true })]);

    expect(group?.items[0]?.problem).toBeNull();
    expect(group?.items[1]?.problem?.cause).toBe(
      'npm test ×8: the step ended because the agent kept repeating it. Error: FAIL a.spec',
    );
  });

  it('names the first problem of the step', () => {
    expect(problemSummary(events).firstId).toBeNull();
    expect(
      problemSummary([
        ...events,
        ...commandEvents(8, 'x', { executable: 'make', exitCode: 1, actor: 'server' }, second),
      ]).firstId,
    ).toBe('event-8');
  });
});

describe('foldActions', () => {
  const rowsOf = (count: number, failAt = -1) =>
    foldActions(
      groupByAttempt(
        Array.from({ length: count }, (_, index) =>
          commandEvents(index * 3 + 1, `a${index}`, {
            executable: 'make',
            exitCode: index === failAt ? 1 : 0,
            actor: 'server',
          }),
        ).flat(),
      ).flatMap((group) => group.items),
    );

  it('folds more than five consecutive actions into one row and keeps five as they are', () => {
    expect(rowsOf(5)).toHaveLength(5);
    const rows = rowsOf(7);
    expect(rows).toHaveLength(1);
    expect('run' in rows[0] ? rows[0].run.items : []).toHaveLength(7);
  });

  it('never folds a problem and lets it break the run', () => {
    const rows = rowsOf(14, 6);
    expect(rows.map((row) => ('run' in row ? row.run.items.length : 'problem'))).toEqual([6, 'problem', 7]);
  });
});

describe('old log events', () => {
  const sent = (summaries?: string[]) =>
    stepEvent(2, {
      kind: 'handoff.sent',
      handoffId: 1,
      targetStep: 'implement',
      artifactKinds: ['requirements', 'log'],
      issueIds: [],
      ...(summaries ? { summaries } : {}),
    });
  const logged = stepEvent(1, {
    kind: 'artifact.produced',
    artifactKind: 'log',
    documentId: 2,
    summary: '{"type":"system"}',
  });

  it('drops the log artifact and its summary from a handoff', () => {
    const [group] = groupByAttempt([logged, sent(['the plan', '{"type":"system","subtype":"init"}'])]);
    expect(group?.items).toHaveLength(1);
    expect(group?.items[0]?.event).toMatchObject({ artifactKinds: ['requirements'], summaries: ['the plan'] });
  });

  it('leaves a handoff without summaries as it is, except for the log kind', () => {
    const [group] = groupByAttempt([sent()]);
    const event = group?.items[0]?.event;
    expect(event).toMatchObject({ artifactKinds: ['requirements'] });
    expect(event).not.toHaveProperty('summaries');
  });
});

describe('issues across windows', () => {
  const opened = stepEvent(1, { kind: 'issue.opened', issueId: 'i-1', source: 'pipeline', title: 'lint failed' });
  const resolved = stepEvent(5, { kind: 'issue.resolved', issueId: 'i-1', evidence: 'pipeline a-2' });
  const received = (seq: number) => stepEvent(seq, { kind: 'handoff.received', handoffId: 3, issueIds: ['i-1'] });
  const kinds = (events: StepEvent[]) =>
    groupByAttempt(events).flatMap((group) => group.items.map((item) => item.event.kind));

  it('shows an issue as one problem card in its window, also when the event is repeated', () => {
    const again = { ...opened, eventId: 'again', seq: 2 };
    const [group] = groupByAttempt([opened, again]);
    expect(group?.items).toHaveLength(1);
    expect(group?.items[0]).toMatchObject({
      side: 'left',
      problem: { cause: 'lint failed', action: 'issue i-1' },
    });
  });

  it('shows an issue as one input card in the target window, also when the delivery is repeated', () => {
    expect(kinds([received(1), received(2)])).toEqual(['handoff.received']);
  });

  it('shows the same issue again in a later attempt', () => {
    const second = { attemptId: 'attempt-2' };
    const again = stepEvent(
      6,
      { kind: 'issue.opened', issueId: 'i-1', source: 'pipeline', title: 'lint failed' },
      second,
    );
    const groups = groupByAttempt([opened, again]);
    expect(groups.map((group) => group.items.map((item) => item.event.kind))).toEqual([
      ['issue.opened'],
      ['issue.opened'],
    ]);
    const receivedAgain = stepEvent(7, { kind: 'handoff.received', handoffId: 4, issueIds: ['i-1'] }, second);
    expect(groupByAttempt([received(1), receivedAgain]).map((group) => group.items.length)).toEqual([1, 1]);
  });

  it('adds a card for the resolution and keeps the problem card', () => {
    expect(kinds([opened, resolved])).toEqual(['issue.opened', 'issue.resolved']);
  });

  it('links an issue to its first problem event and marks it resolved', () => {
    const link = { eventId: 'event-1', title: 'lint failed', source: 'pipeline', line: '', returnedTo: null };
    expect(issueLinks([opened, resolved]).get('i-1')).toEqual({ ...link, resolved: true });
    expect(issueLinks([opened]).get('i-1')).toEqual({ ...link, resolved: false });
  });
});

describe('actorOf', () => {
  const items = (events: StepEvent[]) => groupByAttempt(events).flatMap((group) => group.items);
  const kindOf = (body: StepEventBody) => actorOf(items([stepEvent(1, body)])[0]).kind;

  it('names the actor of each kind of card', () => {
    expect(kindOf({ kind: 'agent.launched', ...launch })).toBe('agent');
    expect(kindOf({ kind: 'artifact.produced', artifactKind: 'plan', documentId: 2, summary: 's' })).toBe('server');
    expect(kindOf({ kind: 'http.call', method: 'GET', url: 'https://x.test', statusCode: 200, durationMs: 5 })).toBe(
      'server',
    );
    expect(kindOf({ kind: 'activity.started', spanId: 'a', title: 'Check out' })).toBe('server');
    expect(kindOf({ kind: 'handoff.received', handoffId: 4, issueIds: [] })).toBe('pipeline');
    expect(kindOf({ kind: 'input.received', name: 'plan', inputKind: 'plan', documentId: 1, summary: 's' })).toBe(
      'pipeline',
    );
    expect(
      kindOf({
        kind: 'input.received',
        name: 'instructions',
        inputKind: 'instructions:plan',
        documentId: 1,
        summary: 's',
      }),
    ).toBe('person');
  });

  it('takes a command from the one who ran it, and git from git', () => {
    expect(actorOf(items(commandEvents(1, 's', { executable: 'make' }))[0]).kind).toBe('agent');
    expect(actorOf(items(commandEvents(1, 's', { executable: 'git', exitCode: 1 }))[0])).toEqual({
      kind: 'git',
      name: 'Git',
    });
  });
});

describe('groupByActor', () => {
  const input = (seq: number, name: string) =>
    stepEvent(seq, { kind: 'input.received', name, inputKind: name, documentId: seq, summary: name });
  const artifact = (seq: number) =>
    stepEvent(seq, { kind: 'artifact.produced', artifactKind: 'plan', documentId: seq, summary: 'a plan' });
  const grouped = (events: StepEvent[]) =>
    groupByActor(groupByAttempt(events).flatMap((group) => group.items)).map((item) => item.grouped);

  it('groups a run of cards from one actor on one side', () => {
    expect(grouped([input(1, 'plan'), input(2, 'diff'), input(3, 'ref')])).toEqual([false, true, true]);
  });

  it('starts a new group when the actor changes', () => {
    expect(grouped([artifact(1), ...commandEvents(2, 's', { executable: 'make' }), artifact(4)])).toEqual([
      false,
      false,
      false,
    ]);
  });

  it('starts a new group when the side changes', () => {
    const events = [
      stepEvent(1, { kind: 'handoff.sent', handoffId: 1, targetStep: null, artifactKinds: [], issueIds: [] }),
      stepEvent(2, { kind: 'handoff.received', handoffId: 2, issueIds: [] }),
    ];
    expect(grouped(events)).toEqual([false, false]);
  });

  it('makes no item for a stored host suspension and groups the cards around it as without it', () => {
    const suspended = stepEvent(3, { kind: 'host.suspended', durationMs: 40 * 60_000 });
    const tool = (seq: number) =>
      stepEvent(seq, { kind: 'agent.tool', tool: 'shell', target: 'ls', status: 'ok', durationMs: 1, resultLine: '' });
    const shape = (events: StepEvent[]) =>
      groupByActor(groupByAttempt(events).flatMap((group) => group.items)).map((item) => ({
        kind: item.event.kind,
        grouped: item.grouped,
        work: item.bubble?.work.map((work) => work.kind),
      }));
    const agentEvents = [stepEvent(1, { kind: 'agent.launched', ...launch }), tool(2), suspended, tool(4)];
    expect(shape(agentEvents)).toEqual(shape(agentEvents.filter((event) => event !== suspended)));

    const reads = (events: StepEvent[]) =>
      groupByAttempt(events).flatMap((group) => group.items.map((item) => item.reads));
    const read = (seq: number, span: string) => commandEvents(seq, span, { executable: 'git', args: ['status'] });
    expect(reads([...read(1, 'a'), suspended, ...read(4, 'b')])).toEqual([2]);
  });

  it('breaks at an attempt boundary when it is applied to each attempt', () => {
    const events = [artifact(1), artifact(2), artifact(3)].map((event, index) =>
      index === 2 ? { ...event, attemptId: 'attempt-2' } : event,
    );
    const marks = groupByAttempt(events).map((group) => groupByActor(group.items).map((item) => item.grouped));
    expect(marks).toEqual([[false, true], [false]]);
  });

  it('gives a process died attempt end the sentence of its visit and no problem', () => {
    const events = [stepEvent(1, { kind: 'attempt.interrupted', route: 'process died', summary: 'process died' })];
    const note = { at: '2026-01-01T10:00:00.000Z', relaunched: true };
    const sentence = interruptionSentence(note, localTime);

    const [group] = groupByAttempt(events, new Map([['attempt-1', note]]));

    expect(group?.outcome).toBe(sentence);
    expect(group?.items.at(-1)?.outcome).toBe(sentence);
    expect(group?.items.at(-1)?.problem).toBeNull();
    expect(problemSummary(events).count).toBe(0);
  });
});
