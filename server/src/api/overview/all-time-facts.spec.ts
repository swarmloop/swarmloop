import { backgroundWork } from '../../core/runtime/background-work';
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { RunsView } from '../../contract/api';
import type { EpicFactsRow, FactsRepository, FirstTryRow } from '../../history/stats/facts.repository';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { LoopEventEntity, RunEntity, StepStatEntity } from '../../history/entities';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { FactsRepository as RealFactsRepository } from '../../history/stats/facts.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { meterDatabase } from '../database-meter.spec-helpers';
import { AllTimeFactsService } from './all-time-facts';

const EPICS: EpicFactsRow = {
  epicCount: 0,
  taskCount: 0,
  averageEpicUsd: 0,
  averageTaskUsd: 0,
  priciest: null,
};

/** A repository that counts the reads it is asked for and gives the first-try row it is told to. */
function repository(merged: string[]) {
  const state: {
    merged: string[];
    firstTry: FirstTryRow;
    reads: number;
    failing: boolean;
    tasks: { id: number; activeMs: number }[];
    gate?: Promise<void>;
  } = {
    merged,
    firstTry: { merged: 1, firstTry: 1 },
    reads: 0,
    failing: false,
    tasks: [],
  };
  const facts = {
    mergedKeys: async () => {
      state.reads += 1;
      await state.gate;
      if (state.failing) throw new Error('database busy');
      return [...state.merged];
    },
    firstTry: async () => state.firstTry,
    epics: async () => EPICS,
    timedUnits: async () => ({ tasks: state.tasks, epics: [] }),
  } as unknown as FactsRepository;
  return { state, facts };
}

function viewOf(...merged: string[]): RunsView {
  return { runs: [...merged.map((key) => ({ key, outcome: 'merged' })), { key: 'open', outcome: null }] } as RunsView;
}

describe('AllTimeFactsService', () => {
  it('works the median task time out of the active time of the tasks merged, leaving out a task with none', async () => {
    const { state, facts } = repository(['a']);
    state.tasks = [
      { id: 1, activeMs: 1000 },
      { id: 2, activeMs: 3000 },
      { id: 3, activeMs: 0 },
    ];
    const service = new AllTimeFactsService(facts);

    expect((await service.of(viewOf('a'))).times).toEqual({ taskMs: 2000, epicMs: null });
  });

  it('counts when the server starts and counts nothing more while the runs that merged stay the same', async () => {
    const { state, facts } = repository(['a', 'b']);
    const service = new AllTimeFactsService(facts);

    service.onModuleInit();
    const first = await service.of(viewOf('b', 'a'));
    const again = await service.of(viewOf('a', 'b'));

    expect(first.firstTry).toEqual({ merged: 1, firstTry: 1 });
    expect(again).toBe(first);
    expect(state.reads).toBe(1);
    await service.onModuleDestroy();
  });

  it('counts again when a run merges, and when one leaves', async () => {
    const { state, facts } = repository(['a']);
    const service = new AllTimeFactsService(facts);
    await service.of(viewOf('a'));

    state.merged = ['a', 'b'];
    state.firstTry = { merged: 2, firstTry: 1 };
    const merged = await service.of(viewOf('a', 'b'));
    state.merged = ['b'];
    state.firstTry = { merged: 1, firstTry: 0 };
    const removed = await service.of(viewOf('b'));

    expect(merged.firstTry).toEqual({ merged: 2, firstTry: 1 });
    expect(removed.firstTry).toEqual({ merged: 1, firstTry: 0 });
  });

  it('counts once for requests that ask together', async () => {
    const { state, facts } = repository([]);
    const service = new AllTimeFactsService(facts);
    await service.of(viewOf());

    state.merged = ['a'];
    await Promise.all([service.of(viewOf('a')), service.of(viewOf('a')), service.of(viewOf('a'))]);

    expect(state.reads).toBe(2);
  });

  it('counts a run list the database is ahead of once, and does not count again for each answer that asks for it', async () => {
    const { state, facts } = repository(['a', 'b']);
    const service = new AllTimeFactsService(facts);
    // Each answer asks for the run list again, as the Overview's push does; the first three answers are enough to show it.
    let answers = 0;
    service.onCounted(() => {
      answers += 1;
      if (answers <= 3) service.current(viewOf('a'));
    });

    await service.of(viewOf('a'));
    await backgroundWork.settled();

    expect(state.reads).toBe(1);
  });

  it('gives the figures counted before when a new count fails, and tries again on the next request', async () => {
    const { state, facts } = repository([]);
    const service = new AllTimeFactsService(facts);
    const before = await service.of(viewOf());

    state.failing = true;
    state.merged = ['a'];
    expect(await service.of(viewOf('a'))).toBe(before);

    state.failing = false;
    state.firstTry = { merged: 5, firstTry: 5 };
    expect((await service.of(viewOf('a'))).firstTry).toEqual({ merged: 5, firstTry: 5 });
  });

  it('fails a request when nothing was ever counted, and the next one counts', async () => {
    const { state, facts } = repository([]);
    const service = new AllTimeFactsService(facts);
    state.failing = true;

    await expect(service.of(viewOf())).rejects.toThrow('database busy');

    state.failing = false;
    expect((await service.of(viewOf())).epics).toEqual(EPICS);
  });

  it('ends a count in flight before the module closes', async () => {
    const { state, facts } = repository([]);
    const service = new AllTimeFactsService(facts);
    service.onModuleInit();

    await service.onModuleDestroy();

    expect(state.reads).toBe(1);
  });

  it('ends a count that the count started queues, when the merged runs moved during it', async () => {
    const { state, facts } = repository([]);
    const service = new AllTimeFactsService(facts);
    let moved = false;
    service.onCounted(() => {
      if (moved) return;
      moved = true;
      state.merged = ['b'];
      state.firstTry = { merged: 2, firstTry: 2 };
      service.current(viewOf('b'));
    });
    service.onModuleInit();

    await service.onModuleDestroy();

    expect(state.reads).toBe(2);
    expect(service.current(viewOf('b'))?.firstTry).toEqual({ merged: 2, firstTry: 2 });
  });

  describe('current', () => {
    it('never waits for a count: it starts one when the merged runs moved and gives the figures counted before', async () => {
      const { state, facts } = repository([]);
      const service = new AllTimeFactsService(facts);
      expect(service.current(viewOf())).toBeUndefined();
      await service.onModuleDestroy();
      const before = service.current(viewOf());
      expect(before?.firstTry).toEqual({ merged: 1, firstTry: 1 });
      expect(state.reads).toBe(1);

      let release = (): void => undefined;
      state.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      state.merged = ['a'];
      state.firstTry = { merged: 2, firstTry: 2 };
      expect(service.current(viewOf('a'))).toBe(before);
      expect(service.current(viewOf('a'))).toBe(before);
      release();
      await service.onModuleDestroy();

      expect(state.reads).toBe(2);
      expect(service.current(viewOf('a'))?.firstTry).toEqual({ merged: 2, firstTry: 2 });
      expect(state.reads).toBe(2);
    });

    it('logs a count that failed and tries again on the next call', async () => {
      const { state, facts } = repository([]);
      const service = new AllTimeFactsService(facts);
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      state.failing = true;

      expect(service.current(viewOf())).toBeUndefined();
      await service.onModuleDestroy();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('database busy'));
      warn.mockRestore();

      state.failing = false;
      service.current(viewOf());
      await service.onModuleDestroy();
      expect(service.current(viewOf())).toBeDefined();
    });
  });

  it('tells the listeners after each count, and not after they unsubscribe', async () => {
    const { state, facts } = repository([]);
    const service = new AllTimeFactsService(facts);
    const heard: number[] = [];
    const stop = service.onCounted(() => heard.push(state.reads));

    await service.of(viewOf());
    state.merged = ['a'];
    await service.of(viewOf('a'));
    stop();
    state.merged = [];
    await service.of(viewOf());

    expect(heard).toEqual([1, 2]);
  });

  it('counts from the run rows: no call, step or loop row and no brief is read', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const calls = db.app.get(AgentCallRepository);
      const merged = JSON.stringify({ merged: { repo: { sha: 'abc', by: 'ada', at: '2026-11-10T09:00:00.000Z' } } });
      const keys: string[] = [];
      for (let index = 0; index < 3; index += 1) {
        const run = await data.getRepository(RunEntity).save({
          key: `task-${index}`,
          title: '',
          status: 'done',
          currentStep: 'done',
          runtime: 'claude',
          codeHost: '',
          createdAt: '2026-11-10T00:00:00.000Z',
          updatedAt: '2026-11-10T00:00:00.000Z',
          doneAt: '2026-11-10T01:00:00.000Z',
          state: 'done',
          mergeOutcome: merged,
        } as Partial<RunEntity>);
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
        await seedCall(calls, { runKey: run.key, statId: stat.id, usd: 1 });
        await data
          .getRepository(LoopEventEntity)
          .save([
            { runId: run.id, counter: 'review', attempt: 1, reason: 'why', createdAt: '2026-11-10T01:00:00.000Z' },
          ] as LoopEventEntity[]);
        await data.getRepository(RunEntity).update({ id: run.id }, { activeMs: (index + 1) * 1000, returns: 1 });
        await db.app.get(DocumentRepository).putDocument(run, 'brief', 'THE-BRIEF-TEXT');
        keys.push(run.key);
      }
      const service = new AllTimeFactsService(db.app.get(RealFactsRepository));
      await backgroundWork.settled();
      const meter = meterDatabase(data);

      const { result, sources, strings } = await meter.measure(() => service.of(viewOf(...keys)));

      expect(sources.filter((source) => /agent_exchanges|step_stats|loop_events/.test(source))).toEqual([]);
      expect(strings.filter((text) => text.includes('THE-BRIEF-TEXT'))).toEqual([]);
      expect(result.times.taskMs).toBe(2000);
      expect(result.firstTry).toEqual({ merged: 3, firstTry: 0 });
      await service.onModuleDestroy();
    } finally {
      await db.close();
    }
  });
});
