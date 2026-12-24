import { DataSource } from 'typeorm';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { seedCall, seedPingCall } from '../agent-calls/agent-call.spec-helpers';
import { BacklogMessageEntity, BacklogTurnEntity } from '../backlog/planner.entities';
import { CommandEntity, DocumentEntity, LoopEventEntity, RunEntity, StepStatEntity } from '../entities';
import { ServerStallEntity } from '../waits/server-stall.entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { StatsRepository } from './stats.repository';

function run(key: string, createdAt: string): Partial<RunEntity> {
  return {
    key,
    status: 'done',
    currentStep: 'done',
    runtime: 'claude',
    codeHost: '',
    createdAt,
    updatedAt: createdAt,
  };
}

describe('StatsRepository', () => {
  it('reads the runs from a time on, with their steps and returns, and when the first run started', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const [old, recent] = await data
        .getRepository(RunEntity)
        .save([run('old', '2026-10-01T00:00:00.000Z'), run('recent', '2026-11-05T00:00:00.000Z')]);
      const stat = (runId: number, usd: number): Partial<StepStatEntity> => ({
        runId,
        usd,
        step: 'implement',
        attempt: 1,
        model: 'm',
        startedAt: '2026-11-05T00:00:00.000Z',
        finishedAt: '2026-11-05T00:01:00.000Z',
        durationMs: 60_000,
        status: 'done',
      });
      const stored = await data.getRepository(StepStatEntity).save([stat(old.id, 1), stat(recent.id, 2)]);
      expect(stored).toHaveLength(2);
      await data.getRepository(LoopEventEntity).save([
        {
          runId: old.id,
          counter: 'review',
          attempt: 1,
          reason: 'review_quality',
          createdAt: '2026-10-01T01:00:00.000Z',
        },
        { runId: recent.id, counter: 'pipeline', attempt: 1, reason: 'ci', createdAt: '2026-11-05T01:00:00.000Z' },
        // A run created before the range, sent back inside it: a return counts when it is recorded.
        { runId: old.id, counter: 'checks', attempt: 1, reason: 'lint', createdAt: '2026-11-05T02:00:00.000Z' },
      ]);
      const stats = db.app.get(StatsRepository);

      const since = await stats.rows('2026-11-01T00:00:00.000Z');
      expect(since.firstRunAt).toBe('2026-10-01T00:00:00.000Z');
      expect(since.runs.map((row) => row.key)).toEqual(['recent']);
      // The old run's step finished inside the range, so it counts there.
      expect(since.steps.map((row) => row.usd)).toEqual([1, 2]);
      // Neither step recorded a runtime: each carries its run's, also the older run's outside the list.
      expect(since.steps.map((row) => row.runtime)).toEqual(['claude', 'claude']);
      expect(since.loops.map((row) => row.counter)).toEqual(['pipeline', 'checks']);

      const all = await stats.rows(null);
      expect(all.runs.map((row) => row.key)).toEqual(['old', 'recent']);
      expect(all.steps).toHaveLength(2);
      expect(all.loops).toHaveLength(3);
      expect(await stats.rows('2027-01-01T00:00:00.000Z')).toEqual({
        firstRunAt: '2026-10-01T00:00:00.000Z',
        runs: [],
        doneRuns: [],
        steps: [],
        turns: [],
        loops: [],
        stalls: [],
        person: { answers: [], planChats: [], backlogMessages: [] },
      });
    } finally {
      await db.close();
    }
  });

  it('takes the cost, tokens and report time of a visit from its step row, joining no call row, and the pings of a run as rows of their own', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const calls = db.app.get(AgentCallRepository);
      const [one] = await data.getRepository(RunEntity).save([run('one', '2026-11-05T00:00:00.000Z')]);
      const visit = await data.getRepository(StepStatEntity).save({
        runId: one?.id,
        step: 'implement',
        attempt: 1,
        model: 'm',
        startedAt: '2026-11-05T00:00:00.000Z',
        finishedAt: '2026-11-05T00:01:00.000Z',
        durationMs: 60_000,
        status: 'done',
        usd: 0.75,
        tokensIn: 131,
        tokensOut: 9,
        reportMs: 4_000,
      });
      await data.getRepository(StepStatEntity).save({
        runId: one?.id,
        step: 'merge-request',
        attempt: 1,
        model: 'm',
        startedAt: '2026-11-05T00:02:00.000Z',
        finishedAt: '2026-11-05T00:03:00.000Z',
        durationMs: 60_000,
        status: 'done',
        usd: 0.5,
        tokensIn: 7,
        tokensOut: 3,
      });
      await seedCall(calls, {
        runKey: 'one',
        statId: visit.id,
        usd: 40,
        input: 10,
        cacheRead: 100,
        cacheWrite: 20,
        output: 5,
      });
      await seedCall(calls, { runKey: 'one', statId: visit.id, usd: 40, input: 1000, output: 4 });
      // Left out: an unlinked row, a ping of a run nobody stored, and a turn of the backlog planner.
      await seedCall(calls, { runKey: 'one', usd: 7, output: 1000 });
      await seedPingCall(data, calls, { runKey: 'gone', usd: 3 });
      const turn = await calls.open({
        kind: 'call',
        startedAt: '2026-11-05T00:00:00.000Z',
        resumed: false,
        runtime: 'claude',
        model: 'm',
        requestText: 'turn',
        turnKey: 'turn-1',
      });
      await calls.addRequest(turn, { model: 'm', input: 1, cacheRead: 0, cacheWrite: 0, output: 1, usd: 5, price: {} });
      await seedPingCall(data, calls, { runKey: 'one', step: 'implement', usd: 0.125, cacheRead: 300, output: 2 });

      const { steps } = await db.app.get(StatsRepository).rows(null);

      expect(steps).toHaveLength(3);
      expect(steps[1]).toMatchObject({ step: 'merge-request', usd: 0.5, tokensIn: 7, tokensOut: 3 });
      expect(steps[0]).toMatchObject({
        step: 'implement',
        usd: 0.75,
        runtime: 'claude',
        tokensIn: 131,
        tokensOut: 9,
        durationMs: 60_000,
      });
      expect(steps[0]?.ping).toBeUndefined();
      expect(steps[2]).toMatchObject({
        runId: one?.id,
        step: 'implement',
        usd: 0.125,
        runtime: 'claude',
        tokensIn: 300,
        tokensOut: 2,
        ping: true,
      });
    } finally {
      await db.close();
    }
  });

  it('reads what people wrote from a time on: answers with a person, the latest plan chats and backlog messages', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const [one, two] = await data
        .getRepository(RunEntity)
        .save([run('one', '2026-11-05T00:00:00.000Z'), run('two', '2026-10-01T00:00:00.000Z')]);
      const command = (id: string, type: string, actor: string | null, createdAt: string): Partial<CommandEntity> => ({
        id,
        runId: one.id,
        type,
        payload: '{}',
        actor,
        state: 'done',
        createdAt,
        updatedAt: createdAt,
      });
      await data
        .getRepository(CommandEntity)
        .save([
          command('new', 'answer', 'ada', '2026-11-05T00:00:00.000Z'),
          command('old', 'answer', 'ada', '2026-10-01T00:00:00.000Z'),
          command('anonymous', 'answer', null, '2026-11-05T00:00:00.000Z'),
          command('other', 'resume', 'ada', '2026-11-05T00:00:00.000Z'),
        ]);
      const chat = (runId: number, body: string, createdAt: string): Partial<DocumentEntity> => ({
        runId,
        stepStatId: 0,
        kind: 'plan_chat',
        attempt: 1,
        body,
        path: 'p',
        createdAt,
      });
      await data
        .getRepository(DocumentEntity)
        .save([
          chat(one.id, 'first', '2026-11-04T00:00:00.000Z'),
          chat(one.id, 'second', '2026-11-05T00:00:00.000Z'),
          chat(two.id, 'stale', '2026-10-01T00:00:00.000Z'),
        ]);
      const message = (
        key: string,
        author: string,
        kind: string,
        createdAt: string,
      ): Partial<BacklogMessageEntity> => ({
        backlogId: 1,
        messageKey: key,
        author,
        kind,
        text: 't',
        createdAt,
      });
      await data
        .getRepository(BacklogMessageEntity)
        .save([
          message('a', 'person', 'message', '2026-11-05T00:00:00.000Z'),
          message('b', 'planner', 'message', '2026-11-05T00:00:00.000Z'),
          message('c', 'person', 'message', '2026-10-01T00:00:00.000Z'),
          message('d', 'person', 'reply', '2026-11-05T00:00:00.000Z'),
        ]);

      const { person } = await db.app.get(StatsRepository).rows('2026-11-01T00:00:00.000Z');

      expect(person).toEqual({
        answers: [{ id: 'new', createdAt: '2026-11-05T00:00:00.000Z' }],
        planChats: ['second'],
        backlogMessages: [{ createdAt: '2026-11-05T00:00:00.000Z' }],
      });
    } finally {
      await db.close();
    }
  });

  it('reads the latest plan chat of a run created before the range that got a message inside it', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const [old] = await data.getRepository(RunEntity).save([run('old', '2026-10-01T00:00:00.000Z')]);
      await data.getRepository(CommandEntity).save({
        id: 'chat',
        runId: old.id,
        type: 'plan-chat',
        payload: '{}',
        actor: 'ada',
        state: 'done',
        createdAt: '2026-11-05T00:00:00.000Z',
        updatedAt: '2026-11-05T00:00:00.000Z',
      });
      await data.getRepository(DocumentEntity).save({
        runId: old.id,
        stepStatId: 0,
        kind: 'plan_chat',
        attempt: 1,
        body: 'latest',
        path: 'p',
        createdAt: '2026-11-05T00:00:00.000Z',
      });

      const { person } = await db.app.get(StatsRepository).rows('2026-11-01T00:00:00.000Z');

      expect(person.planChats).toEqual(['latest']);
    } finally {
      await db.close();
    }
  });

  it('reads no document of a run that did not change inside the range', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const [old] = await data.getRepository(RunEntity).save([run('old', '2026-10-01T00:00:00.000Z')]);
      await data.getRepository(DocumentEntity).save({
        runId: old.id,
        stepStatId: 0,
        kind: 'plan_chat',
        attempt: 1,
        body: 'unread',
        path: 'p',
        createdAt: '2026-11-05T00:00:00.000Z',
      });

      const { person } = await db.app.get(StatsRepository).rows('2026-11-01T00:00:00.000Z');

      expect(person.planChats).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('reads the server stalls from the start of the range, all when there is none, also without runs', async () => {
    const db = await repositoryDatabase();
    try {
      const stall = (startedAt: string): Partial<ServerStallEntity> => ({
        startedAt,
        durationMs: 20_000,
        kind: 'host-paused',
        runningAgents: 0,
        runningChecks: 0,
        runningSetups: 0,
        cpuPercent: 0,
        memoryBytes: 0,
      });
      await db.app
        .get(DataSource)
        .getRepository(ServerStallEntity)
        .save([stall('2026-10-01T00:00:00.000Z'), stall('2026-11-05T00:00:00.000Z')]);
      const stats = db.app.get(StatsRepository);

      expect((await stats.rows('2026-11-01T00:00:00.000Z')).stalls).toEqual([
        { startedAt: '2026-11-05T00:00:00.000Z', durationMs: 20_000, kind: 'host-paused' },
      ]);
      expect((await stats.rows(null)).stalls).toHaveLength(2);
    } finally {
      await db.close();
    }
  });

  it('gives a run the prompt a name and a title need: a prefix when it holds the first text line, else the whole text', async () => {
    const db = await repositoryDatabase();
    try {
      const long = 'x'.repeat(5000);
      const marks = `${'-'.repeat(4500)}\nreal title\nmore`;
      const prompts = [`first line\n${long}`, long, marks, 'short'];
      await db.app
        .get(DataSource)
        .getRepository(RunEntity)
        .save(prompts.map((prompt, index) => ({ ...run(`prompt-${index}`, '2026-11-05T00:00:00.000Z'), prompt })));

      const rows = await db.app.get(StatsRepository).rows(null);

      const [prefixed, oneLine, markOnly, small] = rows.runs.map((row) => row.prompt ?? '');
      expect(prefixed.split('\n')[0]).toBe('first line');
      expect(oneLine).toBe(long);
      expect(markOnly).toBe(marks);
      expect(small).toBe('short');
    } finally {
      await db.close();
    }
  });

  it('marks a planned run: waiting with the reason NOT_STARTED, and no other run', async () => {
    const db = await repositoryDatabase();
    try {
      const at = '2026-11-05T00:00:00.000Z';
      const reason = JSON.stringify({ code: 'NOT_STARTED', message: 'Waits for f95', on: 'backlog' });
      await db.app
        .get(DataSource)
        .getRepository(RunEntity)
        .save([
          { ...run('planned', at), status: 'waiting', state: 'waiting', stateReason: reason },
          { ...run('waiting', at), status: 'waiting', state: 'waiting', stateReason: null },
          { ...run('plain', at) },
        ]);

      const rows = await db.app.get(StatsRepository).rows(null);

      expect(rows.runs.map((row) => [row.key, row.planned])).toEqual([
        ['planned', 1],
        ['waiting', 0],
        ['plain', 0],
      ]);
    } finally {
      await db.close();
    }
  });

  it('reads the backlog turns that ended in the range and a turn with no end at its creation', async () => {
    const db = await repositoryDatabase();
    try {
      const turn = (
        key: string,
        createdAt: string,
        extra: Partial<BacklogTurnEntity> = {},
      ): Partial<BacklogTurnEntity> => ({
        backlogId: 1,
        turnKey: key,
        status: 'done',
        runtime: 'claude',
        model: 'm',
        usd: 2,
        milestoneId: null,
        finishedAt: null,
        createdAt,
        ...extra,
      });
      await db.app
        .get(DataSource)
        .getRepository(BacklogTurnEntity)
        .save([
          turn('ended-inside', '2026-10-01T00:00:00.000Z', { finishedAt: '2026-11-05T00:00:00.000Z' }),
          turn('ended-before', '2026-11-04T00:00:00.000Z', { finishedAt: '2026-10-05T00:00:00.000Z' }),
          turn('no-end-inside', '2026-11-06T00:00:00.000Z'),
          turn('no-end-before', '2026-10-06T00:00:00.000Z'),
          turn('of-milestone', '2026-10-07T00:00:00.000Z', { effort: 'high' }),
        ]);
      const stats = db.app.get(StatsRepository);
      const since = '2026-11-01T00:00:00.000Z';

      const inRange = await stats.read(since);

      expect(inRange.turns.map((row) => row.finishedAt)).toEqual([
        '2026-11-05T00:00:00.000Z',
        '2026-11-06T00:00:00.000Z',
      ]);
      expect((await stats.read(null)).turns).toHaveLength(5);
    } finally {
      await db.close();
    }
  });

  it('reads each table once for a range, the runs by their own rows, and reads no document, person or stall', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const meter = meterDatabase(data);
      const stats = db.app.get(StatsRepository);

      const { sources } = await meter.measure(() => stats.counted('2026-11-01T00:00:00.000Z'));

      const reads = (table: string): number =>
        sources.filter((source) => new RegExp(`\\b(FROM|JOIN)\\s+["\`]?${table}["\`]?\\b`, 'i').test(source)).length;
      expect(
        ['step_stats', 'agent_exchanges', 'loop_events', 'backlog_turns', 'backlog_milestones', 'backlogs'].map(reads),
      ).toEqual([1, 1, 1, 1, 0, 0]);
      // The runs' rows come from one statement; the step statement only joins the run for its runtime.
      expect(sources.filter((source) => /\bFROM\s+["`]?runs["`]?\b/i.test(source))).toHaveLength(1);
      expect(['documents', 'commands', 'backlog_messages', 'server_stalls', 'agent_exchange_texts'].map(reads)).toEqual(
        [0, 0, 0, 0, 0],
      );
    } finally {
      await db.close();
    }
  });

  it('reads the top-level runs done in the range whenever they were created, and no planned run', async () => {
    const db = await repositoryDatabase();
    try {
      const reason = JSON.stringify({ code: 'NOT_STARTED', message: 'Waits for f95', on: 'backlog' });
      const [parent] = await db.app
        .get(DataSource)
        .getRepository(RunEntity)
        .save([{ ...run('parent', '2026-10-01T00:00:00.000Z'), state: 'done', doneAt: '2026-11-05T00:00:00.000Z' }]);
      await db.app
        .get(DataSource)
        .getRepository(RunEntity)
        .save([
          { ...run('child', '2026-10-01T00:00:00.000Z'), parentRunId: parent.id, doneAt: '2026-11-05T00:00:00.000Z' },
          { ...run('earlier', '2026-10-01T00:00:00.000Z'), state: 'done', doneAt: '2026-10-05T00:00:00.000Z' },
          { ...run('open', '2026-10-01T00:00:00.000Z'), doneAt: null },
          {
            ...run('planned', '2026-10-01T00:00:00.000Z'),
            state: 'waiting',
            stateReason: reason,
            doneAt: '2026-11-05T00:00:00.000Z',
          },
        ]);

      const { doneRuns } = await db.app.get(StatsRepository).read('2026-11-01T00:00:00.000Z');

      expect(doneRuns).toEqual([
        { id: parent.id, state: 'done', mergeOutcome: null, doneAt: '2026-11-05T00:00:00.000Z' },
      ]);
    } finally {
      await db.close();
    }
  });
});
