import { Logger } from '@nestjs/common';
import type { RunsView } from '../../contract/api';
import type { RunRepository } from '../../history/runs/run.repository';
import type { EpicFactsRow, FactsRepository, FirstTryRow } from '../../history/stats/facts.repository';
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
  const state: { merged: string[]; firstTry: FirstTryRow; reads: number; failing: boolean; gate?: Promise<void> } = {
    merged,
    firstTry: { merged: 1, firstTry: 1 },
    reads: 0,
    failing: false,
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
    timedUnits: async () => ({ taskIds: [], epics: [] }),
  } as unknown as FactsRepository;
  const runs = { durationByRun: async () => new Map<number, number>() } as unknown as RunRepository;
  return { state, facts, runs };
}

function viewOf(...merged: string[]): RunsView {
  return { runs: [...merged.map((key) => ({ key, outcome: 'merged' })), { key: 'open', outcome: null }] } as RunsView;
}

describe('AllTimeFactsService', () => {
  it('counts when the server starts and counts nothing more while the runs that merged stay the same', async () => {
    const { state, facts, runs } = repository(['a', 'b']);
    const service = new AllTimeFactsService(facts, runs);

    service.onModuleInit();
    const first = await service.of(viewOf('b', 'a'));
    const again = await service.of(viewOf('a', 'b'));

    expect(first.firstTry).toEqual({ merged: 1, firstTry: 1 });
    expect(again).toBe(first);
    expect(state.reads).toBe(1);
    await service.onModuleDestroy();
  });

  it('counts again when a run merges, and when one leaves', async () => {
    const { state, facts, runs } = repository(['a']);
    const service = new AllTimeFactsService(facts, runs);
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
    const { state, facts, runs } = repository([]);
    const service = new AllTimeFactsService(facts, runs);
    await service.of(viewOf());

    state.merged = ['a'];
    await Promise.all([service.of(viewOf('a')), service.of(viewOf('a')), service.of(viewOf('a'))]);

    expect(state.reads).toBe(2);
  });

  it('gives the figures counted before when a new count fails, and tries again on the next request', async () => {
    const { state, facts, runs } = repository([]);
    const service = new AllTimeFactsService(facts, runs);
    const before = await service.of(viewOf());

    state.failing = true;
    state.merged = ['a'];
    expect(await service.of(viewOf('a'))).toBe(before);

    state.failing = false;
    state.firstTry = { merged: 5, firstTry: 5 };
    expect((await service.of(viewOf('a'))).firstTry).toEqual({ merged: 5, firstTry: 5 });
  });

  it('fails a request when nothing was ever counted, and the next one counts', async () => {
    const { state, facts, runs } = repository([]);
    const service = new AllTimeFactsService(facts, runs);
    state.failing = true;

    await expect(service.of(viewOf())).rejects.toThrow('database busy');

    state.failing = false;
    expect((await service.of(viewOf())).epics).toEqual(EPICS);
  });

  it('ends a count in flight before the module closes', async () => {
    const { state, facts, runs } = repository([]);
    const service = new AllTimeFactsService(facts, runs);
    service.onModuleInit();

    await service.onModuleDestroy();

    expect(state.reads).toBe(1);
  });

  describe('current', () => {
    it('never waits for a count: it starts one when the merged runs moved and gives the figures counted before', async () => {
      const { state, facts, runs } = repository([]);
      const service = new AllTimeFactsService(facts, runs);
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
      const { state, facts, runs } = repository([]);
      const service = new AllTimeFactsService(facts, runs);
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
    const { state, facts, runs } = repository([]);
    const service = new AllTimeFactsService(facts, runs);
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
});
