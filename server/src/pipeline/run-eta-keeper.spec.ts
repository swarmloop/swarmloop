import { DataSource } from 'typeorm';
import { STEPS } from '../contract/steps/steps';
import { TAKES_LONGER, WAITS_FOR_YOU } from '../contract/views/eta';
import { SEED_RUN_MS, seedFor } from '../eta/seed';
import type { RunEta } from '../contract/views/eta';
import { FlowRepository } from '../history/documents/flow.repository';
import type { FinalFigures, SeenRun } from '../history/figures/final-figures';
import type { FinalFiguresStore } from '../history/figures/final-figures.store';
import { RunEtaStore } from '../history/kept-figures/run-eta.store';
import { repositoryDatabase } from '../history/repository.spec-helpers';
import { stateColumns } from '../history/run-state';
import { RunEntity } from '../history/runs/run.entity';
import { RunRepository } from '../history/runs/run.repository';
import type { EtaHistoryRepository, FinishedRun } from '../history/stats/eta-history.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { LiveHub } from '../live/live.hub';
import { RunWaitEntity } from '../history/waits/run-wait.entity';
import { EtaSummary } from './eta-summary';
import { RunEtaKeeper } from './run-eta-keeper';

const MIN = 60_000;
const START = Date.UTC(2026, 0, 1);

/** A finished plain run that spent `minutes` in `implement`, from its first entry to its end. */
function finished(id: number, minutes: number): FinishedRun {
  const entered = new Date(START - 10_000 * MIN + id * 60 * MIN).toISOString();
  const left = new Date(Date.parse(entered) + minutes * MIN).toISOString();
  return {
    id,
    kind: 'plain',
    createdAt: entered,
    mergedAt: null,
    steps: [{ step: 'implement', enteredAt: entered, lastFinishedAt: left }],
    waits: [],
  };
}

async function setup(samples: number[] = [10, 20, 30]) {
  const db = await repositoryDatabase();
  const source = db.app.get(DataSource);
  const listeners: ((run: SeenRun, figures: FinalFigures | null) => void)[] = [];
  const figures = {
    onRunSeen: (listener: (run: SeenRun, made: FinalFigures | null) => void) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
  } as unknown as FinalFiguresStore;
  const history = { finishedRuns: async () => samples.map((minutes, index) => finished(index + 100, minutes)) };
  const summary = new EtaSummary(history as unknown as EtaHistoryRepository, figures);
  const keeper = new RunEtaKeeper(
    figures,
    summary,
    db.app.get(RunEtaStore),
    db.app.get(FlowRepository),
    db.app.get(VisitRepository),
    db.clock,
  );
  const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
  const notices: string[][] = [];
  db.app.get(LiveHub).onChanged((change) => {
    if (change.kind === 'run') notices.push([...change.columns]);
  });
  const heard = async () => {
    const row = await source.getRepository(RunEntity).findOneByOrFail({ id: run.id });
    listeners.forEach((listener) => listener(row, null));
    await keeper.idle();
  };
  const move = async (change: Partial<RunEntity>) => {
    await source.getRepository(RunEntity).update({ id: run.id }, change);
    await heard();
  };
  const working = (extra: Partial<RunEntity> = {}) => {
    const { state, stateReason } = stateColumns(run, { status: 'running' });
    return move({
      status: 'running',
      state,
      stateReason,
      currentStep: 'implement',
      stepStartedAt: db.clock.iso(),
      ...extra,
    });
  };
  /** Time passes: the clock and the timers of the keeper move together. */
  const pass = async (minutes: number) => {
    db.clock.advance(minutes * MIN);
    await jest.advanceTimersByTimeAsync(minutes * MIN);
    await keeper.idle();
  };
  const stored = async (): Promise<RunEta | null> => {
    const row = await source.getRepository(RunEntity).findOneByOrFail({ id: run.id });
    return row.eta === null ? null : (JSON.parse(row.eta) as RunEta);
  };
  /** The store tells of a done run that spent `minutes` in implement: the windows of the step numbers change. */
  const hearDone = (id: number, minutes: number) => {
    const done = finished(id, minutes);
    const row = {
      id,
      key: `done-${id}`,
      status: 'done',
      createdAt: done.createdAt,
      updatedAt: done.createdAt,
      doneAt: done.createdAt,
      parentRunId: null,
      epicAt: null,
      mergeOutcome: null,
      finalFigures: null,
      spentUsd: 0,
      activeMs: 0,
      returns: 0,
      state: 'done',
      stateReason: null,
      currentStep: 'done',
      stepStartedAt: null,
    } as SeenRun;
    listeners.forEach((listener) => listener(row, { steps: done.steps, waits: [] } as unknown as FinalFigures));
    return keeper.idle();
  };
  const at = (minutes: number) => new Date(db.clock.now() + minutes * MIN).toISOString();
  return { db, source, run, keeper, notices, move, working, pass, stored, heard, hearDone, at };
}

describe('RunEtaKeeper', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] }));
  afterEach(() => jest.useRealTimers());

  it('stores the estimate when the run enters a step: the median of the earlier runs in it', async () => {
    const { db, keeper, working, stored, at } = await setup();
    try {
      await working();

      expect(await stored()).toEqual({ leftMs: 20 * MIN, doneAt: at(20) });
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('works nothing out for a change that moves none of its inputs, its own notice included', async () => {
    const { db, keeper, working, pass, heard, stored, notices, at } = await setup();
    try {
      await working();
      const first = await stored();
      const doneAt = at(20);
      notices.length = 0;

      await pass(5);
      await heard();

      expect(await stored()).toEqual(first);
      expect(first).toMatchObject({ doneAt });
      expect(notices).toEqual([]);
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('stores waits for you while a person is waited for, and counts the wait out of the time spent when it ends', async () => {
    const { db, source, run, keeper, working, move, pass, stored, at } = await setup();
    try {
      await working();
      await pass(5);
      const waiting = stateColumns(run, { status: 'waiting', reason: { code: 'NEEDS_ANSWERS', message: 'x' } });
      await source.getRepository(RunWaitEntity).insert({
        runId: run.id,
        kind: 'person',
        code: 'NEEDS_ANSWERS',
        startedAt: db.clock.iso(),
      });
      await move({ status: 'waiting', state: waiting.state, stateReason: waiting.stateReason });
      expect(await stored()).toEqual(WAITS_FOR_YOU);

      await pass(10);
      await source.getRepository(RunWaitEntity).update({ runId: run.id }, { endedAt: db.clock.iso() });
      const back = stateColumns(run, { status: 'running' });
      await move({ status: 'running', state: back.state, stateReason: back.stateReason });

      // 5 minutes worked before the wait: the samples longer than that still need 5, 15 and 25 minutes.
      expect(await stored()).toEqual({ leftMs: 15 * MIN, doneAt: at(15) });
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('works the estimate out again when its time in the step passes a sample, and says it takes longer than usual past the last one', async () => {
    const { db, keeper, working, pass, stored, at } = await setup();
    try {
      await working();

      await pass(10);
      expect(await stored()).toEqual({ leftMs: 15 * MIN, doneAt: at(15) });

      await pass(10);
      expect(await stored()).toEqual({ leftMs: 10 * MIN, doneAt: at(10) });

      await pass(10);
      expect(await stored()).toEqual(TAKES_LONGER);
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('works the estimate of a followed run out again when a finished run enters a window', async () => {
    const { db, keeper, working, hearDone, stored, at } = await setup();
    try {
      await working();
      expect(await stored()).toMatchObject({ leftMs: 20 * MIN });

      await hearDone(9, 40);

      expect(await stored()).toEqual({ leftMs: 25 * MIN, doneAt: at(25) });
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it("gives an open relaunch the time of the steps it still runs, and a run with none its step's own number", async () => {
    const { db, run, keeper, working, stored } = await setup();
    try {
      const flows = db.app.get(FlowRepository);
      await flows.noteFlow(run.key, ['planning'], null);
      await flows.noteFlow(run.key, ['checks', 'ci'], 'checks', 'rebase');

      await working({ currentStep: 'checks' });

      // checks, commit, merge-request and pipeline: one visit each, a share of the seed while there is no history.
      expect((await stored())?.leftMs).toBe((4 * SEED_RUN_MS) / STEPS.length);
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('gives a run in a step with no history the seed of that step', async () => {
    const { db, keeper, working, stored } = await setup();
    try {
      await working({ currentStep: 'checks' });

      expect((await stored())?.leftMs).toBe(seedFor('checks'));
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('clears the estimate of a run that ended and stops its timer', async () => {
    const { db, run, keeper, working, move, pass, stored, notices } = await setup();
    try {
      await working();
      const done = stateColumns(run, { status: 'done' });
      await move({ status: 'done', state: done.state, stateReason: done.stateReason });
      expect(await stored()).toBeNull();
      notices.length = 0;

      await pass(30);

      expect(await stored()).toBeNull();
      expect(notices).toEqual([]);
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('works the estimate out again at the next change of the run when a try failed', async () => {
    const { db, keeper, working, heard, stored } = await setup();
    try {
      jest.spyOn(db.app.get(RunEtaStore), 'factsOf').mockRejectedValueOnce(new Error('database is away'));

      await working();
      expect(await stored()).toBeNull();

      await heard();
      expect(await stored()).toMatchObject({ leftMs: 20 * MIN });
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('stops its timers when it closes', async () => {
    const { db, keeper, working, pass, stored, at } = await setup();
    try {
      await working();
      const before = await stored();
      expect(before).toEqual({ leftMs: 20 * MIN, doneAt: at(20) });

      await keeper.onModuleDestroy();
      await pass(10);

      expect(await stored()).toEqual(before);
    } finally {
      await db.close();
    }
  });
});
