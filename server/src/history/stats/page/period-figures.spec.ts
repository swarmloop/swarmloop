import { DataSource } from 'typeorm';
import { plannedStatements } from '../../../testing/query-count.spec-helpers';
import { RunEntity } from '../../entities';
import { repositoryDatabase } from '../../repository.spec-helpers';
import type { PeriodWindow } from './period-figures';
import { StatsPageRepository } from './repository';
import { NOT_STARTED, run, seedHistory, type Database } from './page.spec-helpers';

const UTC: PeriodWindow = {
  fromUtc: '2026-11-05T00:00:00.000Z',
  toUtc: '2026-11-06T00:00:00.000Z',
  tzOffset: 0,
  unit: 'day',
};
/** 5 November in India (330 minutes ahead of UTC): from 18:30 UTC of the day before. */
const IST: PeriodWindow = {
  fromUtc: '2026-11-04T18:30:00.000Z',
  toUtc: '2026-11-05T18:30:00.000Z',
  tzOffset: -330,
  unit: 'day',
};

async function figuresOf(db: Database, window: PeriodWindow, totals = false) {
  return db.app.get(StatsPageRepository).periodFigures(window, totals);
}

describe('StatsPageRepository.periodFigures', () => {
  let db: Database;

  beforeEach(async () => {
    db = await repositoryDatabase();
    await seedHistory(db);
  });

  afterEach(() => db.close());

  it('gives the totals of the tasks, epics and runs of the window in UTC', async () => {
    const figures = await figuresOf(db, UTC);

    expect(figures.tasks).toEqual({
      finished: 5,
      active: 1,
      failed: 1,
      averageUsd: 2.4,
      medianUsd: 2,
      medianMs: 1000,
      back: 2,
      medianReturns: 0,
      firstTry: 3,
    });
    expect(figures.epics).toEqual({
      finished: 1,
      active: 0,
      failed: 0,
      averageUsd: 6.5,
      medianUsd: 6.5,
      medianMs: 10800000,
      back: 1,
      medianReturns: 2,
      firstTry: 0,
    });
    expect(figures.runs).toEqual({ total: 7, done: 5, active: 1, failed: 1, merged: 4, medianMs: 2000 });
  });

  it('counts the local day of the viewer: a run that started on the UTC day before is in it, one that ends after is not', async () => {
    const figures = await figuresOf(db, IST);

    expect(figures.tasks).toMatchObject({ finished: 6, active: 1, failed: 1, back: 2, firstTry: 4, medianUsd: 2 });
    expect(figures.tasks.averageUsd).toBeCloseTo(13 / 6);
    expect(figures.tasks.medianMs).toBe(1000);
    expect(figures.tasks.medianReturns).toBe(0);
    expect(figures.epics.finished).toBe(1);
    expect(figures.runs).toEqual({ total: 8, done: 6, active: 1, failed: 1, merged: 5, medianMs: 1000 });
  });

  it('gives the spend and the stalls of the window, and the came-back counts of its counted runs', async () => {
    const utc = await figuresOf(db, UTC, true);
    const ist = await figuresOf(db, IST, true);

    expect(utc).toMatchObject({ totals: { usd: 4, stalls: 1 }, cameBack: [5, 0, 2, 0, 0] });
    expect(ist).toMatchObject({ totals: { usd: 6.5, stalls: 2 }, cameBack: [6, 0, 2, 0, 0] });
    expect((await figuresOf(db, UTC)).totals).toBeNull();
  });

  it('gives the dearest done epic, with its parts, span, returns and title, and the dearest done run', async () => {
    const figures = await figuresOf(db, UTC);

    expect(figures.dearestEpic).toEqual({
      id: expect.any(Number),
      key: 'epic-1',
      title: 'Epic title',
      prompt: 'Epic prompt',
      usd: 6.5,
      tasks: 2,
      ms: 10800000,
      returns: 2,
    });
    expect(figures.dearestRun).toMatchObject({ key: 'task-skip', usd: 9, tasks: 0, ms: 0, returns: 0 });
  });

  it('gives the buckets of the local hours and days, with the same units as the totals', async () => {
    const hours = await db.app.get(StatsPageRepository).periodFigures({ ...UTC, unit: 'hour' });
    const localHours = await db.app.get(StatsPageRepository).periodFigures({ ...IST, unit: 'hour' });

    expect(hours.buckets.map((bucket) => bucket.key)).toEqual(['00', '01', '02', '03', '09', '10', '12']);
    expect(hours.buckets.find((bucket) => bucket.key === '02')).toEqual({
      key: '02',
      tasksDone: 1,
      epicsDone: 1,
      taskMedianUsd: 2,
      taskMedianMs: 2000,
      firstTryShare: 0,
    });
    expect(localHours.buckets.map((bucket) => bucket.key)).toEqual(['00', '05', '06', '07', '08', '14', '15', '17']);
    expect(localHours.buckets.find((bucket) => bucket.key === '08')).toEqual({
      key: '08',
      tasksDone: 2,
      epicsDone: 0,
      taskMedianUsd: 2.5,
      taskMedianMs: 1500,
      firstTryShare: 0.5,
    });
  });

  it('keys the day buckets by the local day, and the bucket sums equal the totals in both offsets', async () => {
    const repository = db.app.get(StatsPageRepository);
    for (const [window, tasks, epics] of [
      [UTC, 5, 1],
      [IST, 6, 1],
    ] as const) {
      for (const unit of ['day', 'hour'] as const) {
        const figures = await repository.periodFigures({ ...window, unit });
        expect(figures.buckets.reduce((sum, bucket) => sum + bucket.tasksDone, 0)).toBe(tasks);
        expect(figures.buckets.reduce((sum, bucket) => sum + bucket.epicsDone, 0)).toBe(epics);
        expect(figures.tasks.finished).toBe(tasks);
      }
    }
    const day = await repository.periodFigures(IST);
    expect(day.buckets).toEqual([
      {
        key: '2026-11-05',
        tasksDone: 6,
        epicsDone: 1,
        taskMedianUsd: 2,
        taskMedianMs: 1000,
        firstTryShare: 4 / 6,
      },
    ]);
  });

  it('gives zeros and nulls for a window with no run', async () => {
    const figures = await figuresOf(db, {
      ...UTC,
      fromUtc: '2000-01-01T00:00:00.000Z',
      toUtc: '2000-01-02T00:00:00.000Z',
    });

    expect(figures).toMatchObject({
      tasks: { finished: 0, active: 0, failed: 0, averageUsd: null, medianUsd: null, medianMs: null, firstTry: 0 },
      runs: { total: 0, done: 0, merged: 0, medianMs: null },
      buckets: [],
      cameBack: [0, 0, 0, 0, 0],
      totals: null,
      dearestEpic: null,
      dearestRun: null,
    });
  });

  it('reads the runs, quarters and stalls by their indexes, for a week and for all time, with no sequential scan', async () => {
    const repository = db.app.get(StatsPageRepository);
    await db.app.get(DataSource).query(
      `INSERT INTO runs (key, status, current_step, runtime, code_host, created_at, updated_at, state, shell_edits)
       SELECT 'old-' || n, 'done', 'done', 'claude', '', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z', 'done', n
       FROM generate_series(1, 300) AS n`,
    );
    await db.app.get(DataSource).query('ANALYZE runs');
    // Only the totals form reads the quarters and the stalls: the current period is read without them.
    const week = await plannedStatements(db.app, () =>
      repository.periodFigures(
        {
          fromUtc: '2026-11-02T00:00:00.000Z',
          toUtc: '2026-11-09T00:00:00.000Z',
          tzOffset: 0,
          unit: 'day',
        },
        true,
      ),
    );
    const allTime = await plannedStatements(db.app, () =>
      repository.periodFigures(
        {
          fromUtc: '1970-01-01T00:00:00.000Z',
          toUtc: '9999-01-01T00:00:00.000Z',
          tzOffset: 0,
          unit: 'day',
        },
        true,
      ),
    );

    for (const { planned } of [week, allTime]) {
      expect(planned.flatMap((statement) => statement.sequentialScans)).toEqual([]);
      const indexes = planned.flatMap((statement) => statement.indexes);
      expect(indexes).toEqual(expect.arrayContaining(['IDX_figure_quarters_at', 'IDX_server_stalls_started_at']));
    }
    // A week's top-level runs are read by their creation time, and its parts by their index on the parent and on the
    // creation time. All time covers every run, so the planner reads the top-level runs by their parent index instead.
    const weekIndexes = week.planned.flatMap((statement) => statement.indexes);
    expect(weekIndexes).toEqual(
      expect.arrayContaining(['IDX_runs_top_created_at', 'IDX_runs_created_at', 'IDX_runs_parent_run_id']),
    );
    expect(allTime.planned.flatMap((statement) => statement.indexes)).toContain('IDX_runs_parent_run_id');
  });
});

describe('StatsPageRepository.periodFigures, rule by rule', () => {
  let db: Database;

  beforeEach(async () => {
    db = await repositoryDatabase();
  });

  afterEach(() => db.close());

  /** Saves the runs of one case on a fresh history, then reads the window of 5 November in UTC. */
  async function figuresWith(...rows: RunEntity[]) {
    await db.app.get(DataSource).getRepository(RunEntity).save(rows);
    return figuresOf(db, UTC);
  }

  it('counts a waiting run that is not planned as active', async () => {
    const figures = await figuresWith(
      run('waiting', '2026-11-05T10:00:00.000Z', { status: 'waiting', state: 'waiting', mergeOutcome: null }),
    );

    expect(figures.tasks).toMatchObject({ finished: 0, active: 1, failed: 0 });
    expect(figures.runs).toMatchObject({ total: 1, active: 1 });
  });

  it('leaves out a planned run, one waiting with its not-started reason', async () => {
    const figures = await figuresWith(
      run('planned', '2026-11-05T10:00:00.000Z', {
        status: 'waiting',
        state: 'waiting',
        stateReason: NOT_STARTED,
        mergeOutcome: null,
      }),
    );

    expect(figures.runs.total).toBe(0);
    expect(figures.tasks.active).toBe(0);
  });

  it('counts a run once its state is no longer waiting, though its not-started reason is still stored', async () => {
    const figures = await figuresWith(
      run('started', '2026-11-05T10:00:00.000Z', {
        status: 'running',
        state: 'running',
        stateReason: NOT_STARTED,
        mergeOutcome: null,
      }),
    );

    expect(figures.runs.total).toBe(1);
    expect(figures.tasks.active).toBe(1);
  });

  it('leaves out a zero cost and a zero time from the medians of the tasks', async () => {
    const figures = await figuresWith(
      run('free', '2026-11-05T10:00:00.000Z', { spentUsd: 0, activeMs: 0 }),
      run('paid', '2026-11-05T11:00:00.000Z', { spentUsd: 2, activeMs: 1000 }),
    );

    expect(figures.tasks).toMatchObject({ finished: 2, medianUsd: 2, medianMs: 1000 });
  });

  it('counts a run with status done and no state as done in the medians', async () => {
    const figures = await figuresWith(
      run('stateless', '2026-11-05T10:00:00.000Z', { state: null, spentUsd: 3, activeMs: 3000 }),
    );

    expect(figures.tasks).toMatchObject({ finished: 1, medianUsd: 3, medianMs: 3000 });
    expect(figures.runs.done).toBe(1);
  });

  it('rounds the median of two costs half a cent up', async () => {
    // The median of 0.12 and 0.13 is 0.125, half a cent, which rounds up to 0.13.
    const figures = await figuresWith(
      run('cheaper', '2026-11-05T10:00:00.000Z', { spentUsd: 0.12, activeMs: 1000 }),
      run('dearer', '2026-11-05T11:00:00.000Z', { spentUsd: 0.13, activeMs: 1000 }),
    );

    expect(figures.tasks.medianUsd).toBe(0.13);
  });
});
