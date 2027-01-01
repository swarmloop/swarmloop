import { DataSource } from 'typeorm';
import { STEPS } from '../contract/steps/steps';
import { SUBTASKS_KIND, type Subtask } from '../contract/steps/subtask';
import { TAKES_LONGER, WAITS_FOR_YOU, type RunEta } from '../contract/views/eta';
import { backgroundWork } from '../core/runtime/background-work';
import { SEED_RUN_MS, seedFor } from '../eta/seed';
import { DocumentRepository } from '../history/documents/document.repository';
import { FlowRepository } from '../history/documents/flow.repository';
import type { FinalFigures, SeenRun } from '../history/figures/final-figures';
import type { FinalFiguresStore } from '../history/figures/final-figures.store';
import { RunEtaStore } from '../history/kept-figures/run-eta.store';
import { repositoryDatabase } from '../history/repository.spec-helpers';
import { stateColumns } from '../history/run-state';
import { RunEntity } from '../history/runs/run.entity';
import { RunRepository } from '../history/runs/run.repository';
import type { PlaceHolder } from '../history/runs/run-state-sql';
import type { EtaHistoryRepository, FinishedRun } from '../history/stats/eta-history.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { LiveHub } from '../live/live.hub';
import { measureStatements } from '../testing/query-count.spec-helpers';
import { StepStatEntity } from '../history/stats/step-stat.entity';
import { RunWaitEntity } from '../history/waits/run-wait.entity';
import { EtaSummary } from './eta-summary';
import { PlaceKeeper } from './places/place-keeper';
import { RunEtaKeeper } from './run-eta-keeper';
import type { AppConfig } from '../config/env/env';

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

/** A merge outcome into the epic, at `at`. */
const mergedAt = (at: string): string => JSON.stringify({ merged: { app: { sha: 'a', by: null, at, url: null } } });

/** A task of an epic's plan. */
const task = (id: string, depends: string[] = [], status: Subtask['status'] = 'waiting'): Subtask => ({
  id,
  title: `Task ${id}`,
  description: '',
  depends,
  files: [],
  proof: '',
  status,
});

/** The estimate that is `ms` left from now. */
const estimate = (db: { clock: { now(): number } }, ms: number): RunEta => ({
  leftMs: ms,
  doneAt: new Date(db.clock.now() + ms).toISOString(),
});

/** `limit` is the place keeper's RUNS_PARALLEL; the runs that hold places are set by `holdPlaces`, and none hold one at first. */
async function setup(samples: number[] = [10, 20, 30], limit = 4) {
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
  let holders: PlaceHolder[] = [];
  const places = new PlaceKeeper(
    { heldPlaces: async () => holders } as unknown as RunRepository,
    { env: { RUNS_PARALLEL: limit } } as unknown as AppConfig,
  );
  /** Sets the runs that hold a place, as the place keeper reads them at its next hand-out. */
  const holdPlaces = async (list: PlaceHolder[]) => {
    holders = list;
    await places.handOut(new Set(['holders']));
  };
  const keeper = new RunEtaKeeper(
    figures,
    summary,
    db.app.get(RunEtaStore),
    db.app.get(FlowRepository),
    db.app.get(VisitRepository),
    db.clock,
    db.app.get(DocumentRepository),
    places,
  );
  const runs = db.app.get(RunRepository);
  const run = await runs.openWaiting('run-1', '/target');
  const notices: { key: string; columns: string[] }[] = [];
  db.app.get(LiveHub).onChanged((change) => {
    if (change.kind === 'run') notices.push({ key: change.key, columns: [...change.columns] });
  });
  /** Hears a run as the wait log hears it, after its change is stored, without waiting for the keeper. */
  const fireRow = (row: SeenRun) => listeners.forEach((listener) => listener(row, null));
  const fire = async (id: number) => fireRow(await source.getRepository(RunEntity).findOneByOrFail({ id }));
  const hearId = async (id: number) => {
    await fire(id);
    await backgroundWork.settled();
  };
  const heard = () => hearId(run.id);
  const moveRun = async (target: Pick<RunEntity, 'id'>, change: Partial<RunEntity>) => {
    await source.getRepository(RunEntity).update({ id: target.id }, change);
    await hearId(target.id);
  };
  const move = (change: Partial<RunEntity>) => moveRun(run, change);
  const workingRun = (target: RunEntity, extra: Partial<RunEntity> = {}) => {
    const { state, stateReason } = stateColumns(target, { status: 'running' });
    return moveRun(target, {
      status: 'running',
      state,
      stateReason,
      currentStep: 'implement',
      stepStartedAt: db.clock.iso(),
      ...extra,
    });
  };
  const working = (extra: Partial<RunEntity> = {}) => workingRun(run, extra);
  /** The run of a task of `parent`, started: the run is made as the pipeline makes a subtask, and begins its step. */
  const startTask = async (parent: RunEntity, taskId: string) => {
    const subtask = await runs.openSubtask(`${parent.key}-${taskId}`, parent.id, taskId);
    await workingRun(subtask);
    return subtask;
  };
  /** Makes `target` an epic whose plan lists these tasks. */
  const planEpic = async (target: RunEntity, tasks: Subtask[]) => {
    await source.getRepository(RunEntity).update({ id: target.id }, { epicAt: db.clock.iso() });
    await db.app.get(DocumentRepository).putDocument(target, SUBTASKS_KIND, JSON.stringify(tasks));
  };
  /** Time passes: the clock moves, and nothing in the keeper looks at it. */
  const pass = async (minutes: number) => {
    db.clock.advance(minutes * MIN);
    await backgroundWork.settled();
  };
  const storedOf = async (target: Pick<RunEntity, 'id'>): Promise<RunEta | null> => {
    const row = await source.getRepository(RunEntity).findOneByOrFail({ id: target.id });
    return row.eta === null ? null : (JSON.parse(row.eta) as RunEta);
  };
  const stored = () => storedOf(run);
  /** The store tells of a done run that spent `minutes` in implement: the windows of the step numbers change. A subtask of `epic` merges into it. */
  const hearDone = (id: number, minutes: number, epic: number | null = null) => {
    const done = finished(id, minutes);
    const row = {
      id,
      key: `done-${id}`,
      status: 'done',
      createdAt: done.createdAt,
      updatedAt: done.createdAt,
      doneAt: done.createdAt,
      parentRunId: epic,
      epicAt: null,
      mergeOutcome: epic === null ? null : mergedAt(done.steps[0].lastFinishedAt),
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
    return backgroundWork.settled();
  };
  const at = (minutes: number) => new Date(db.clock.now() + minutes * MIN).toISOString();
  return {
    db,
    source,
    run,
    keeper,
    places,
    holdPlaces,
    notices,
    move,
    moveRun,
    working,
    workingRun,
    startTask,
    planEpic,
    pass,
    stored,
    storedOf,
    heard,
    fire,
    fireRow,
    hearDone,
    at,
  };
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

  it('works the same estimate out from the row it heard, reading the run by id no more', async () => {
    const { db, source, run, keeper, fireRow, stored, at } = await setup();
    try {
      const { state, stateReason } = stateColumns(run, { status: 'running' });
      await source
        .getRepository(RunEntity)
        .update(
          { id: run.id },
          { status: 'running', state, stateReason, currentStep: 'implement', stepStartedAt: db.clock.iso() },
        );
      const row = await source.getRepository(RunEntity).findOneByOrFail({ id: run.id });

      const { counted } = await measureStatements(source, async () => {
        fireRow(row);
        await backgroundWork.settled();
      });

      expect(await stored()).toEqual({ leftMs: 20 * MIN, doneAt: at(20) });
      expect(
        counted.filter((statement) =>
          /FROM "runs" "RunEntity" WHERE \(\("RunEntity"."id" = \$1\)\)/.test(statement.text),
        ),
      ).toEqual([]);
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

  it('arms no timer that works the estimate out again', async () => {
    const { db, keeper, working, stored, notices } = await setup();
    try {
      await working();
      const first = await stored();
      notices.length = 0;

      db.clock.advance(30 * MIN);
      await jest.advanceTimersByTimeAsync(30 * MIN);
      await backgroundWork.settled();

      expect(await stored()).toEqual(first);
      expect(notices).toEqual([]);
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('writes nothing when the end moved by less than a minute', async () => {
    const { db, keeper, working, move, pass, stored, notices } = await setup();
    try {
      await working();
      const first = await stored();
      notices.length = 0;

      await pass(0.5);
      await move({ stepStartedAt: db.clock.iso() });

      expect(await stored()).toEqual(first);
      expect(notices).toEqual([]);
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('stores none for a run with no visit, writes it once and does not follow it', async () => {
    const { db, run, keeper, hearDone, heard, stored, notices } = await setup();
    try {
      await db.app.get(RunEtaStore).keep(run, estimate(db, 20 * MIN));
      notices.length = 0;

      await heard();
      await heard();
      await heard();
      await hearDone(9, 40);

      expect(await stored()).toBeNull();
      expect(notices.filter((notice) => notice.key === 'run-1')).toHaveLength(1);
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('works a run with no visit out again at neither its own notice nor a change of the step numbers', async () => {
    const { db, run, keeper, hearDone, heard, stored } = await setup();
    try {
      await heard();
      const later = estimate(db, 20 * MIN);
      await db.app.get(RunEtaStore).keep(run, later);

      await heard();
      expect(await stored()).toEqual(later);

      await hearDone(9, 40);
      expect(await stored()).toEqual(later);
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('keeps waits for you for a run that waits after a finished visit', async () => {
    const { db, source, run, keeper, working, move, stored } = await setup();
    try {
      await working();
      await source.getRepository(StepStatEntity).insert({
        runId: run.id,
        step: 'implement',
        attempt: 1,
        startedAt: db.clock.iso(),
        stepStartedAt: db.clock.iso(),
        finishedAt: db.clock.iso(),
        durationMs: 1,
        status: 'done',
      });
      const waiting = stateColumns(run, { status: 'waiting', reason: { code: 'NEEDS_ANSWERS', message: 'x' } });
      await source.getRepository(RunWaitEntity).insert({
        runId: run.id,
        kind: 'person',
        code: 'NEEDS_ANSWERS',
        startedAt: db.clock.iso(),
      });

      await move({ status: 'waiting', state: waiting.state, stateReason: waiting.stateReason, stepStartedAt: null });

      expect(await stored()).toEqual(WAITS_FOR_YOU);
      await keeper.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('works the estimate of a followed run out again when a finished run enters a window', async () => {
    const { db, keeper, working, hearDone, fire, notices, stored, storedOf, at } = await setup();
    try {
      await working();
      expect(await stored()).toMatchObject({ leftMs: 20 * MIN });

      const second = await db.app.get(RunRepository).openWaiting('run-2', '/target');
      await fire(second.id);
      await backgroundWork.settled();
      notices.length = 0;

      await hearDone(9, 40);

      expect(await stored()).toEqual({ leftMs: 25 * MIN, doneAt: at(25) });
      expect(await storedOf(second)).toBeNull();
      expect(notices.map((notice) => notice.key)).not.toContain('run-2');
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

  it('clears the estimate of a run that ended', async () => {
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

  describe('an epic', () => {
    const next = seedFor(STEPS[STEPS.indexOf('implement') + 1]);
    const seed = seedFor('implement');
    /** The left time a fresh task of `implement` stores: its estimate is kept in whole milliseconds. */
    const seedLeft = Math.floor(seed);

    it("stores the longest chain of its tasks' stored estimates plus its next step, never its own step-table estimate", async () => {
      const { db, keeper, run, working, pass, planEpic, startTask, stored } = await setup();
      try {
        await planEpic(run, [task('a'), task('b', ['a'])]);
        await working();
        // The epic's time in implement passes every sample of the step; no task has started yet.
        await pass(120);
        expect(await stored()).not.toEqual(TAKES_LONGER);

        await startTask(run, 'a');
        expect(await stored()).toEqual(estimate(db, seedLeft + SEED_RUN_MS + next));

        await startTask(run, 'b');
        expect(await stored()).toEqual(estimate(db, 2 * seedLeft + next));
        await keeper.onModuleDestroy();
      } finally {
        await db.close();
      }
    });

    it("an epic's estimate is spread over the places its run may use: the limit less the places held outside it", async () => {
      const { db, keeper, places, run, holdPlaces, working, planEpic, startTask, stored } = await setup(undefined, 5);
      try {
        // Four of the epic's parts run and hold a place; one other run holds one too. The limit is 5, so 4 places are usable.
        const parts = [901, 902, 903, 904].map((id) => ({ id, parentRunId: run.id }));
        await holdPlaces([...parts, { id: 900, parentRunId: null }]);
        await planEpic(
          run,
          ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((id) => task(id)),
        );
        await working();
        for (const id of ['a', 'b', 'c', 'd']) await startTask(run, id);
        // Four running parts keep their stored estimate and five waiting ones take the seed of a whole subtask.
        expect(await stored()).toEqual(estimate(db, (4 * seedLeft + 5 * SEED_RUN_MS) / 4 + next));
        await places.onModuleDestroy();
        await keeper.onModuleDestroy();
      } finally {
        await db.close();
      }
    });

    it("an epic's estimate takes at least one place, when the runs outside it fill the limit", async () => {
      const { db, keeper, places, run, holdPlaces, working, planEpic, startTask, stored } = await setup(undefined, 5);
      try {
        await holdPlaces(Array.from({ length: 5 }, (_, i) => ({ id: 800 + i, parentRunId: null })));
        await planEpic(run, [task('a'), task('b')]);
        await working();
        await startTask(run, 'a');
        await startTask(run, 'b');
        expect(await stored()).toEqual(estimate(db, 2 * seedLeft + next));
        await places.onModuleDestroy();
        await keeper.onModuleDestroy();
      } finally {
        await db.close();
      }
    });

    it("works out only its own epic again when a subtask's estimate changes: a second epic's row and notices stay as they are", async () => {
      const { db, keeper, run, notices, planEpic, startTask, workingRun, storedOf } = await setup();
      try {
        const second = await db.app.get(RunRepository).openWaiting('run-2', '/target');
        await planEpic(run, [task('a')]);
        await planEpic(second, [task('c')]);
        await workingRun(run);
        await workingRun(second);
        const a = await startTask(run, 'a');
        await startTask(second, 'c');
        await db.app.get(RunEtaStore).keep((await db.app.get(RunRepository).findRun('run-2'))!, TAKES_LONGER);
        notices.length = 0;

        await workingRun(a, { currentStep: 'checks' });

        expect(await storedOf(second)).toEqual(TAKES_LONGER);
        expect(notices.map((notice) => notice.key)).toContain('run-1');
        expect(notices.map((notice) => notice.key)).not.toContain('run-2');
        await keeper.onModuleDestroy();
      } finally {
        await db.close();
      }
    });

    it("waits for the epic's second pass that a subtask's new estimate queues", async () => {
      const { db, source, keeper, run, planEpic, workingRun, fire, storedOf } = await setup();
      const store = db.app.get(RunEtaStore);
      const tasksOf = store.tasksOf.bind(store);
      let reachedSecond!: () => void;
      const reached = new Promise<void>((resolve) => (reachedSecond = resolve));
      let openGate!: () => void;
      const gate = new Promise<void>((resolve) => (openGate = resolve));
      let calls = 0;
      try {
        await planEpic(run, [task('a')]);
        await workingRun(run);
        const subtask = await db.app.get(RunRepository).openSubtask(`${run.key}-a`, run.id, 'a');
        const working = stateColumns(subtask, { status: 'running' });
        await source
          .getRepository(RunEntity)
          .update({ id: subtask.id }, { ...working, currentStep: 'implement', stepStartedAt: db.clock.iso() });
        // The first pass of the epic is the one `hear` queues; the second is the one the subtask's new estimate queues.
        jest.spyOn(store, 'tasksOf').mockImplementation(async (epicId) => {
          calls += 1;
          if (calls === 2) {
            reachedSecond();
            await gate;
          }
          return tasksOf(epicId);
        });

        await fire(subtask.id);
        let settled = false;
        const waited = backgroundWork.settled().then(() => {
          settled = true;
        });
        await reached;

        expect(settled).toBe(false);
        openGate();
        await waited;
        expect(await storedOf(run)).toEqual(estimate(db, seedLeft + next));
        await keeper.onModuleDestroy();
      } finally {
        openGate();
        await db.close();
      }
    });

    it('closing the keeper waits for its queued pass', async () => {
      const { db, source, keeper, run, workingRun, fire, storedOf } = await setup();
      const store = db.app.get(RunEtaStore);
      const factsOf = store.factsOf.bind(store);
      let reachedFacts!: () => void;
      const reached = new Promise<void>((resolve) => (reachedFacts = resolve));
      let openGate!: () => void;
      const gate = new Promise<void>((resolve) => (openGate = resolve));
      try {
        await workingRun(run);
        // A sentinel estimate: the queued pass must replace it once it runs.
        await store.keep((await db.app.get(RunRepository).findRun('run-1'))!, TAKES_LONGER);
        jest.spyOn(store, 'factsOf').mockImplementation(async (runId) => {
          reachedFacts();
          await gate;
          return factsOf(runId);
        });
        await source.getRepository(RunEntity).update({ id: run.id }, { currentStep: 'checks' });
        await fire(run.id);
        await reached;

        let closed = false;
        const close = keeper.onModuleDestroy().then(() => {
          closed = true;
        });
        expect(closed).toBe(false);
        expect(backgroundWork.left()).toContain('RunEtaKeeper');
        openGate();
        await close;
        expect(await storedOf(run)).not.toEqual(TAKES_LONGER);
      } finally {
        openGate();
        await db.close();
      }
    });

    it('is worked out again when a subtask merges: the merged task leaves the chain', async () => {
      const { db, keeper, run, planEpic, startTask, workingRun, moveRun, stored } = await setup();
      try {
        await planEpic(run, [task('a'), task('b', ['a'])]);
        await workingRun(run);
        const a = await startTask(run, 'a');
        expect(await stored()).toEqual(estimate(db, seedLeft + SEED_RUN_MS + next));

        await db.app
          .get(DocumentRepository)
          .putDocument(run, SUBTASKS_KIND, JSON.stringify([task('a', [], 'merged'), task('b', ['a'])]));
        await moveRun(a, { status: 'done', state: 'done', stateReason: null, mergeOutcome: mergedAt(db.clock.iso()) });

        expect(await stored()).toEqual(estimate(db, SEED_RUN_MS + next));
        await keeper.onModuleDestroy();
      } finally {
        await db.close();
      }
    });

    it('waits for you while one of its tasks is blocked', async () => {
      const { db, keeper, run, working, planEpic, startTask, moveRun, stored } = await setup();
      try {
        await planEpic(run, [task('a'), task('b')]);
        const a = await startTask(run, 'a');
        await working();
        expect(await stored()).not.toEqual(WAITS_FOR_YOU);

        const failed = stateColumns(a, { status: 'failed', reason: { code: 'STEP_FAILED', message: 'x' } });
        await moveRun(a, { status: 'failed', state: failed.state, stateReason: failed.stateReason });

        expect(await stored()).toEqual(WAITS_FOR_YOU);
        await keeper.onModuleDestroy();
      } finally {
        await db.close();
      }
    });

    it('stores its own estimate once no task is left', async () => {
      const { db, keeper, run, working, planEpic, stored } = await setup();
      try {
        await planEpic(run, [task('a', [], 'merged')]);
        await working();

        expect(await stored()).toEqual(estimate(db, seed));
        await keeper.onModuleDestroy();
      } finally {
        await db.close();
      }
    });

    it('is worked out again when the step numbers change, as its tasks without a run take the median of the subtask runs', async () => {
      const { db, keeper, run, working, planEpic, hearDone, stored } = await setup();
      try {
        await planEpic(run, [task('a'), task('b', ['a'])]);
        await working();
        expect(await stored()).toEqual(estimate(db, 2 * SEED_RUN_MS + next));

        await hearDone(9, 40, run.id);

        expect(await stored()).toEqual(estimate(db, 2 * 40 * MIN + next));
        await keeper.onModuleDestroy();
      } finally {
        await db.close();
      }
    });
  });
});
