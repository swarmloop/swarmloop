import { DataSource, In } from 'typeorm';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { seedCall, seedPingCall } from '../agent-calls/agent-call.spec-helpers';
import { BacklogTurnEntity } from '../backlog/planner.entities';
import { LoopEventEntity, RunEntity, StepStatEntity } from '../entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import { REBASE_COUNTER } from '../visits/loop-detail';
import { FactsRepository } from './facts.repository';

const MERGED = JSON.stringify({ merged: { repo: { sha: 'abc', by: 'ada', at: '2026-11-10T09:00:00.000Z' } } });
const CLOSED = JSON.stringify({ closed: { repo: 'r', by: null, at: '2026-11-10T09:00:00.000Z' } });
const NOT_STARTED = JSON.stringify({ code: 'not-started', message: 'Waits' });

interface Seed {
  key: string;
  parent?: number;
  hours?: number;
  outcome?: string | null;
  state?: string;
  stateReason?: string;
  title?: string;
}

async function seedRun(data: DataSource, seed: Seed): Promise<RunEntity> {
  const created = '2026-11-10T00:00:00.000Z';
  const done = new Date(Date.parse(created) + (seed.hours ?? 1) * 3_600_000).toISOString();
  return data.getRepository(RunEntity).save({
    key: seed.key,
    title: seed.title ?? '',
    status: 'done',
    currentStep: 'done',
    runtime: 'claude',
    codeHost: '',
    createdAt: created,
    updatedAt: created,
    doneAt: done,
    state: seed.state ?? 'done',
    stateReason: seed.stateReason ?? null,
    mergeOutcome: seed.outcome === undefined ? MERGED : seed.outcome,
    parentRunId: seed.parent ?? null,
  } as Partial<RunEntity>);
}

async function spend(data: DataSource, calls: AgentCallRepository, run: RunEntity, usd: number): Promise<void> {
  const stat = await data.getRepository(StepStatEntity).save({
    runId: run.id,
    step: 'implement',
    attempt: 1,
    model: 'm',
    startedAt: '2026-11-10T00:00:00.000Z',
    finishedAt: '2026-11-10T00:01:00.000Z',
    durationMs: 60_000,
    status: 'done',
  } as Partial<StepStatEntity>);
  await seedCall(calls, { runKey: run.key, statId: stat.id, usd });
}

function loop(runId: number, counter: string): Partial<LoopEventEntity> {
  return { runId, counter, attempt: 1, reason: 'why', createdAt: '2026-11-10T01:00:00.000Z' };
}

describe('FactsRepository', () => {
  it('counts the tasks merged on the first try: a return of their own spoils it, a watch, a stall or a rebase does not', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const solo = await seedRun(data, { key: 'solo' });
      const returned = await seedRun(data, { key: 'returned' });
      const watched = await seedRun(data, { key: 'watched' });
      await seedRun(data, { key: 'closed', outcome: CLOSED });
      await seedRun(data, { key: 'planned', state: 'waiting', stateReason: NOT_STARTED, outcome: null });
      const epic = await seedRun(data, { key: 'epic' });
      const merged = await seedRun(data, { key: 'epic-a', parent: epic.id });
      await seedRun(data, { key: 'epic-skipped', parent: epic.id, outcome: null });
      await data
        .getRepository(LoopEventEntity)
        .save([
          loop(returned.id, 'review'),
          loop(watched.id, 'merge-watch'),
          loop(watched.id, 'ci-wait'),
          loop(watched.id, 'stall'),
          loop(watched.id, REBASE_COUNTER),
          loop(solo.id, 'stall'),
          loop(merged.id, 'checks'),
          loop(epic.id, 'review'),
        ] as LoopEventEntity[]);
      await data.getRepository(RunEntity).update({ id: In([returned.id, merged.id]) }, { returns: 1 });

      // The tasks are solo, returned, watched and the merged subtask. The epic is no task, the closed run did not merge,
      // the planned run and the skipped subtask are in no count. Returned and the subtask have a return of their own.
      expect(await db.app.get(FactsRepository).firstTry()).toEqual({ merged: 4, firstTry: 2 });
      // The runs done with a merged outcome, the planned and the closed one left out.
      expect(await db.app.get(FactsRepository).mergedKeys()).toEqual(['epic', 'epic-a', 'returned', 'solo', 'watched']);
    } finally {
      await db.close();
    }
  });

  it('works out the epics: costs with their subtasks and pings, no backlog turn, the medians and the priciest epic', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const calls = db.app.get(AgentCallRepository);
      const small = await seedRun(data, { key: 'small', hours: 2 });
      const small1 = await seedRun(data, { key: 'small-1', parent: small.id, hours: 1 });
      const big = await seedRun(data, { key: 'big', hours: 6, title: 'The big one' });
      const big1 = await seedRun(data, { key: 'big-1', parent: big.id, hours: 3 });
      const big2 = await seedRun(data, { key: 'big-2', parent: big.id, hours: 4 });
      await seedRun(data, { key: 'big-3', parent: big.id, outcome: null });
      const solo = await seedRun(data, { key: 'solo', hours: 5 });
      await spend(data, calls, small, 1);
      await spend(data, calls, small1, 1);
      await spend(data, calls, big, 2);
      await spend(data, calls, big1, 3);
      await spend(data, calls, big2, 5);
      await spend(data, calls, solo, 4);
      await seedPingCall(data, calls, { runKey: 'big', usd: 10 });
      await data.getRepository(BacklogTurnEntity).insert({
        backlogId: 1,
        turnKey: 'turn',
        status: 'done',
        runtime: 'claude',
        model: 'm',
        usd: 99,
        createdAt: '2026-11-10T00:00:00.000Z',
      });
      await data
        .getRepository(LoopEventEntity)
        .save([
          loop(big.id, 'review'),
          loop(big1.id, 'pipeline'),
          loop(big2.id, 'checks'),
          loop(big2.id, 'merge-watch'),
        ] as LoopEventEntity[]);
      await data.getRepository(RunEntity).update({ id: In([big.id, big1.id, big2.id]) }, { returns: 1 });
      await data.getRepository(RunEntity).update({ id: big1.id }, { activeMs: 4000 });

      expect(await db.app.get(FactsRepository).epics()).toEqual({
        epicCount: 2,
        taskCount: 4,
        // small 2, big 20.
        averageEpicUsd: 11,
        // small-1 1, big-1 3, big-2 5, solo 4.
        averageTaskUsd: 3.25,
        priciest: {
          key: 'big',
          title: 'The big one',
          tasks: 2,
          createdAt: '2026-11-10T00:00:00.000Z',
          doneAt: '2026-11-10T06:00:00.000Z',
          returns: 3,
          usd: 20,
        },
      });
      // The tasks merged (small-1, big-1, big-2, solo), the epics merged (small, big) by start and done time.
      const timed = await db.app.get(FactsRepository).timedUnits();
      expect([...timed.tasks].sort((a, b) => a.id - b.id)).toEqual(
        [
          { id: small1.id, activeMs: 0 },
          { id: big1.id, activeMs: 4000 },
          { id: big2.id, activeMs: 0 },
          { id: solo.id, activeMs: 0 },
        ].sort((a, b) => a.id - b.id),
      );
      expect([...timed.epics].sort((a, b) => (a.doneAt ?? '').localeCompare(b.doneAt ?? ''))).toEqual([
        { createdAt: '2026-11-10T00:00:00.000Z', doneAt: '2026-11-10T02:00:00.000Z' },
        { createdAt: '2026-11-10T00:00:00.000Z', doneAt: '2026-11-10T06:00:00.000Z' },
      ]);
    } finally {
      await db.close();
    }
  });

  it('counts the calls of a run that no visit holds in its cost', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const calls = db.app.get(AgentCallRepository);
      const solo = await seedRun(data, { key: 'solo' });
      await spend(data, calls, solo, 2);
      await seedCall(calls, { runKey: 'solo', usd: 3 });

      expect((await db.app.get(FactsRepository).epics()).averageTaskUsd).toBe(5);
    } finally {
      await db.close();
    }
  });

  it('answers with no figures before any run', async () => {
    const db = await repositoryDatabase();
    try {
      const facts = db.app.get(FactsRepository);
      expect(await facts.firstTry()).toEqual({ merged: 0, firstTry: 0 });
      expect(await facts.timedUnits()).toEqual({ tasks: [], epics: [] });
      expect(await facts.epics()).toEqual({
        epicCount: 0,
        taskCount: 0,
        averageEpicUsd: 0,
        averageTaskUsd: 0,
        priciest: null,
      });
    } finally {
      await db.close();
    }
  });

  it('answers each statement in the same number of rows as the runs grow', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const manager = data.manager;
      const sizes = async (): Promise<number[]> => {
        const spy = jest.spyOn(manager, 'query');
        const facts = db.app.get(FactsRepository);
        await facts.firstTry();
        await facts.epics();
        const rows = await Promise.all(spy.mock.results.map((result) => result.value as Promise<unknown[]>));
        spy.mockRestore();
        return rows.map((found) => found.length);
      };
      const grow = async (from: number, to: number): Promise<void> => {
        for (let index = from; index < to; index += 1) {
          const parent = await seedRun(data, { key: `e${index}` });
          await seedRun(data, { key: `e${index}-a`, parent: parent.id });
          await seedRun(data, { key: `t${index}` });
        }
      };
      await grow(0, 2);
      const few = await sizes();
      // An even number more, so the medians keep reading the same number of middle rows.
      await grow(2, 10);
      expect(await sizes()).toEqual(few);
    } finally {
      await db.close();
    }
  });

  it('reads no call, step or loop row: the cost and the returns are on the run rows', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const calls = db.app.get(AgentCallRepository);
      const epic = await seedRun(data, { key: 'epic' });
      const sub = await seedRun(data, { key: 'epic-a', parent: epic.id });
      await spend(data, calls, sub, 2);
      await seedPingCall(data, calls, { runKey: 'epic', usd: 1 });
      await data.getRepository(LoopEventEntity).save([loop(sub.id, 'review')] as LoopEventEntity[]);
      const facts = db.app.get(FactsRepository);
      const meter = meterDatabase(data);

      const { sources } = await meter.measure(async () => {
        await facts.mergedKeys();
        await facts.firstTry();
        await facts.epics();
        await facts.timedUnits();
      });

      expect(sources.length).toBeGreaterThan(0);
      expect(sources.filter((source) => /agent_exchanges|step_stats|loop_events/.test(source))).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
