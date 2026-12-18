import { DataSource } from 'typeorm';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { seedCall, seedPingCall } from '../agent-calls/agent-call.spec-helpers';
import { BacklogMessageEntity, BacklogTurnEntity } from '../backlog/planner.entities';
import { CommandEntity, DocumentEntity, LoopEventEntity, RunEntity, StepStatEntity } from '../entities';
import { ServerStallEntity } from '../waits/server-stall.entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { StatsRepository, type FamilyRows } from './stats.repository';
import { seedActiveMilestone } from './stats.repository.spec-helpers';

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

  it('reads the backlog turns that ended in the range, a turn with no end at its creation, and the turns of the active milestones', async () => {
    const db = await repositoryDatabase();
    try {
      const { milestoneId } = await seedActiveMilestone(db, ['first']);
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
          turn('of-milestone', '2026-10-07T00:00:00.000Z', { milestoneId, effort: 'high' }),
        ]);
      const stats = db.app.get(StatsRepository);
      const since = '2026-11-01T00:00:00.000Z';

      const inRange = await stats.read(since);
      const withMilestone = await stats.counted(since, { milestones: true });

      expect(inRange.turns.map((row) => row.finishedAt)).toEqual([
        '2026-11-05T00:00:00.000Z',
        '2026-11-06T00:00:00.000Z',
      ]);
      expect(withMilestone.turns.map((row) => [row.finishedAt, row.milestoneId])).toEqual([
        ['2026-11-05T00:00:00.000Z', null],
        ['2026-11-06T00:00:00.000Z', null],
        ['2026-10-07T00:00:00.000Z', milestoneId],
      ]);
      expect(withMilestone.turns[2]).toMatchObject({ runtime: 'claude', model: 'm', effort: 'high', usd: 2 });
      expect((await stats.read(null)).turns).toHaveLength(5);
    } finally {
      await db.close();
    }
  });

  it('reads each table once for a range, the runs by their own rows, and reads no document, person or stall', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const { milestoneId } = await seedActiveMilestone(db, ['task']);
      const meter = meterDatabase(data);
      const stats = db.app.get(StatsRepository);

      const { sources } = await meter.measure(() =>
        stats.counted('2026-11-01T00:00:00.000Z', { mergedRuns: true, milestones: true }),
      );

      const reads = (table: string): number =>
        sources.filter((source) => new RegExp(`\\b(FROM|JOIN)\\s+["\`]?${table}["\`]?\\b`, 'i').test(source)).length;
      expect(
        ['step_stats', 'agent_exchanges', 'loop_events', 'backlog_turns', 'backlog_milestones', 'backlogs'].map(reads),
      ).toEqual([1, 1, 1, 1, 1, 1]);
      // The runs' rows come from one statement; the step statement only joins the run for its runtime.
      expect(sources.filter((source) => /\bFROM\s+["`]?runs["`]?\b/i.test(source))).toHaveLength(1);
      expect(['documents', 'commands', 'backlog_messages', 'server_stalls', 'agent_exchange_texts'].map(reads)).toEqual(
        [0, 0, 0, 0, 0],
      );
      expect(milestoneId).toBeGreaterThan(0);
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

  describe('family reads', () => {
    const at = '2026-11-05T00:00:00.000Z';

    /** A family of a top-level run and a subtask, each with a visit, an exchange, a ping and a loop row, and a lone run. */
    async function seedFamilies(db: Awaited<ReturnType<typeof repositoryDatabase>>, loners: number) {
      const data = db.app.get(DataSource);
      const calls = db.app.get(AgentCallRepository);
      const [parent] = await data.getRepository(RunEntity).save([{ ...run('parent', at), state: 'done', doneAt: at }]);
      const [child] = await data.getRepository(RunEntity).save([{ ...run('child', at), parentRunId: parent?.id }]);
      const others = await data
        .getRepository(RunEntity)
        .save(Array.from({ length: loners }, (_, index) => run(`other-${index}`, at)));
      for (const owner of [parent, child, ...others]) {
        const visit = await data.getRepository(StepStatEntity).save({
          runId: owner?.id,
          step: 'implement',
          attempt: 1,
          model: 'm',
          startedAt: at,
          finishedAt: at,
          durationMs: 1000,
          status: 'done',
        });
        await seedCall(calls, { runKey: owner?.key, statId: visit.id, usd: 1 });
        await seedPingCall(data, calls, { runKey: owner?.key, step: 'implement', usd: 0.5 });
        await data.getRepository(LoopEventEntity).save({
          runId: owner?.id,
          counter: 'review',
          attempt: 1,
          reason: 'lint',
          createdAt: at,
        });
      }
      return { parent, child };
    }

    it('gives every run of a family from the key of its subtask, with the rows counted gives for those runs', async () => {
      const db = await repositoryDatabase();
      try {
        await seedFamilies(db, 2);
        const stats = db.app.get(StatsRepository);

        const family: FamilyRows = await stats.families(['child']);
        const all = await stats.counted(null);

        expect(family.runs.map((row) => row.key)).toEqual(['parent', 'child']);
        const ids = new Set(family.runs.map((row) => row.id));
        expect(family.runs).toEqual(all.runs.filter((row) => ids.has(row.id)));
        expect(family.doneRuns).toEqual(all.doneRuns.filter((row) => ids.has(row.id)));
        expect(family.steps).toEqual(all.steps.filter((row) => ids.has(row.runId)));
        expect(family.steps.filter((row) => row.ping)).toHaveLength(2);
        expect(family.loops).toEqual(all.loops.filter((row) => ids.has(row.runId)));
        expect(family).not.toHaveProperty('durationRows');
      } finally {
        await db.close();
      }
    });

    it('runs the same statements however many runs lie outside the family, and none for no key or an unknown key', async () => {
      const counts: number[] = [];
      for (const loners of [1, 5]) {
        const db = await repositoryDatabase();
        try {
          await seedFamilies(db, loners);
          const meter = meterDatabase(db.app.get(DataSource));
          const { statements, sources } = await meter.measure(() => db.app.get(StatsRepository).families(['parent']));
          counts.push(statements);
          expect(sources.every((source) => /\b(IN|run\.key|call\.run_key)\b/.test(source))).toBe(true);
          expect(sources.some((source) => /created_at >=|finished_at >=/.test(source))).toBe(false);
          const none = await meter.measure(() => db.app.get(StatsRepository).families([]));
          expect(none.statements).toBe(0);
          const unknown = await db.app.get(StatsRepository).families(['nobody']);
          expect(unknown.runs).toEqual([]);
          expect(unknown.steps).toEqual([]);
        } finally {
          await db.close();
        }
      }
      expect(counts[0]).toBe(3);
      expect(counts[1]).toBe(counts[0]);
    });

    it('gives only the turns after an id and the turns listed, oldest first', async () => {
      const db = await repositoryDatabase();
      try {
        const turn = (usd: number): Partial<BacklogTurnEntity> => ({
          backlogId: 1,
          turnKey: `turn-${usd}`,
          status: 'done',
          milestoneId: null,
          runtime: 'claude',
          model: 'm',
          usd,
          createdAt: at,
          finishedAt: at,
        });
        const saved = await db.app
          .get(DataSource)
          .getRepository(BacklogTurnEntity)
          .save([turn(1), turn(2), turn(3), turn(4)]);
        const ids = saved.map((row) => row.id);
        const stats = db.app.get(StatsRepository);

        expect((await stats.changedTurns(ids[2], [])).map((row) => row.usd)).toEqual([4]);
        expect((await stats.changedTurns(ids[2], [ids[0]])).map((row) => row.usd)).toEqual([1, 4]);
        expect(await stats.turnFloor()).toEqual({ lastId: ids[3], openIds: [] });
      } finally {
        await db.close();
      }
    });

    it('flags a turn with no finished_at as open, as a boolean, and gives 0 as the last id of none', async () => {
      const db = await repositoryDatabase();
      try {
        const stats = db.app.get(StatsRepository);
        expect(await stats.turnFloor()).toEqual({ lastId: 0, openIds: [] });
        const turn = (key: string, finishedAt: string | null, status = 'done'): Partial<BacklogTurnEntity> => ({
          backlogId: 1,
          turnKey: key,
          status,
          milestoneId: null,
          runtime: 'claude',
          model: 'm',
          usd: 0,
          createdAt: at,
          finishedAt,
        });
        const [running, ended] = await db.app
          .get(DataSource)
          .getRepository(BacklogTurnEntity)
          .save([turn('running', null, 'running'), turn('ended', at)]);
        // The floor holds the last id and a turn still running that began before it.
        expect(await stats.turnFloor()).toEqual({ lastId: ended.id, openIds: [running.id] });
        expect((await stats.changedTurns(0, [])).map((row) => row.open)).toEqual([true, false]);
        expect((await stats.counted(null)).turns.map((row) => row.open)).toEqual([true, false]);
      } finally {
        await db.close();
      }
    });

    it('follows only a turn that is running or waiting: a done turn saved before finished_at and a failed turn that never launched are not followed', async () => {
      const db = await repositoryDatabase();
      try {
        const stats = db.app.get(StatsRepository);
        const turn = (key: string, status: string): Partial<BacklogTurnEntity> => ({
          backlogId: 1,
          turnKey: key,
          status,
          milestoneId: null,
          runtime: 'claude',
          model: 'm',
          usd: 0,
          createdAt: at,
          finishedAt: null,
        });
        const [running, waiting] = await db.app
          .get(DataSource)
          .getRepository(BacklogTurnEntity)
          .save([turn('running', 'running'), turn('waiting', 'waiting')]);
        await db.app
          .get(DataSource)
          .getRepository(BacklogTurnEntity)
          .save([turn('old-done', 'done'), turn('applied', 'applied'), turn('never-launched', 'failed')]);

        const floor = await stats.turnFloor();

        expect(floor.openIds).toEqual([running.id, waiting.id]);
      } finally {
        await db.close();
      }
    });
  });
});
