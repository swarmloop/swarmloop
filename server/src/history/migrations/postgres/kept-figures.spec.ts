import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { bucketsOf } from '../../../api/stats/counting';
import { personMessagesOf } from '../../../api/stats/person';
import { repositoryDatabase } from '../../repository.spec-helpers';
import { FactsRepository } from '../../stats/facts.repository';
import { StatsRepository } from '../../stats/stats.repository';
import { FigureReads } from '../../kept-figures/figure-reads';
import { activeDurationMs, toDurationParts } from '../../runs/reads/active-duration';
import { RunEntity } from '../../entities';
import { KeptFigures1801200000000 } from './1801200000000-kept-figures';
import { fillKeptFigures } from './kept-figures-fill';
import { seedKeptFixtures, type KeptFixtures } from './kept-figures.spec-helpers';

describe('KeptFigures1801200000000', () => {
  it('leaves the tables, the split index and the run columns in place after down and up twice', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const runner = data.createQueryRunner();
      for (let round = 0; round < 2; round++) {
        await new KeptFigures1801200000000().down(runner);
        await new KeptFigures1801200000000().up(runner);
      }
      await runner.release();
      const tables = await data.query<{ table_name: string }[]>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()
         AND table_name IN ('chat_spend', 'figure_quarters', 'figure_totals') ORDER BY table_name`,
      );
      const index = await data.query<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'IDX_figure_quarters_split'`,
      );
      const columns = await data.query<{ column_name: string }[]>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'runs'
         AND column_name IN ('subtasks_usd', 'subtasks_tokens', 'subtasks_returns', 'subtasks_active_ms', 'shell_edits',
           'active_parts', 'requirements_met', 'requirements_total') ORDER BY column_name`,
      );
      expect(tables.map((table) => table.table_name)).toEqual(['chat_spend', 'figure_quarters', 'figure_totals']);
      expect(index[0]?.indexdef).toContain('NULLS NOT DISTINCT');
      expect(columns).toHaveLength(8);
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});

const RANGE = { from: '2026-11-01', to: '2026-11-30' };

describe('fillKeptFigures', () => {
  let db: Awaited<ReturnType<typeof repositoryDatabase>>;
  let data: DataSource;
  let seeded: KeptFixtures;

  beforeAll(async () => {
    db = await repositoryDatabase();
    data = db.app.get(DataSource);
    seeded = await seedKeptFixtures(db);
    await data.transaction((manager) => fillKeptFigures(manager));
  });

  afterAll(async () => {
    await db.close();
  });

  const total = async (scope: string) => (await db.app.get(FigureReads).totals([scope]))[0];

  it('keeps each run the active time of the one rule, folded visit by visit, and the shell edits of its steps', async () => {
    const stored = await data.query<{ id: number; active_ms: number; active_parts: unknown; shell_edits: number }[]>(
      'SELECT id, active_ms, active_parts, shell_edits FROM runs ORDER BY id',
    );
    for (const row of stored) {
      const stats = await data.query<
        {
          id: number;
          step: string;
          durationMs: number;
          stepStartedAt: string | null;
          startedAt: string;
          finishedAt: string;
          reportMs: number;
        }[]
      >(
        `SELECT id, step, duration_ms AS "durationMs", step_started_at AS "stepStartedAt", started_at AS "startedAt",
           finished_at AS "finishedAt", report_ms AS "reportMs" FROM step_stats WHERE run_id = $1 ORDER BY id`,
        [row.id],
      );
      const parts = toDurationParts(stats, new Map(stats.map((stat) => [stat.id, stat.reportMs])));
      expect(row.active_ms).toBe(activeDurationMs(parts));
      expect(row.active_parts === null).toBe(stats.length === 0);
    }
    expect(stored.find((row) => row.id === seeded.merged.id)).toMatchObject({ active_ms: 1_330_000, shell_edits: 4 });
    const [{ sum }] = await data.query<{ sum: number }[]>('SELECT SUM(active_ms) AS sum FROM runs');
    const [{ quarters }] = await data.query<{ quarters: number }[]>(
      'SELECT SUM(active_ms) AS quarters FROM figure_quarters',
    );
    expect((await total('all')).activeMs).toBe(sum);
    expect(quarters).toBe(sum);
  });

  it('adds the subtasks to their epic and each chat to its spend', async () => {
    const epic = await data.getRepository(RunEntity).findOneByOrFail({ id: seeded.epic.id });
    const children = await data.getRepository(RunEntity).findBy({ parentRunId: seeded.epic.id });
    expect(children).toHaveLength(2);
    expect(epic).toMatchObject({
      subtasksUsd: 2.75,
      subtasksTokens: 292,
      subtasksReturns: 2,
      subtasksActiveMs: 1_330_000,
    });
    const chats = await data.query<{ chat_id: string; usd: number }[]>(
      `SELECT chat_id, SUM(own_usd) AS usd FROM agent_exchanges WHERE chat_id IS NOT NULL GROUP BY chat_id ORDER BY chat_id`,
    );
    const kept = await data.query<{ chat_id: string; usd: number }[]>(
      'SELECT chat_id, usd FROM chat_spend ORDER BY chat_id',
    );
    expect(kept).toEqual(chats);
    expect(kept.map((chat) => chat.chat_id)).toEqual(expect.arrayContaining(['chat-a', 'chat-b', 'chat-c']));
  });

  it('keeps the totals of the scopes: spend, planner spend, returns by counter, and the people', async () => {
    const all = await total('all');
    expect(all).toMatchObject({
      tokens: 748 + 154 + 44,
      activeMs: 1_645_000,
      returns: { review: 1, implement: 1, checks: 1, pipeline: 2 },
      personMessages: 9,
      failed: 1,
    });
    expect(all.taskUsd).toBeCloseTo(7.375);
    expect(all.plannerUsd).toBeCloseTo(1.9);
    const backlog = await total('backlog:1');
    expect(backlog.taskUsd).toBeCloseTo(7.375);
    expect(backlog.plannerUsd).toBeCloseTo(1.9);
    const milestone = await total('milestone:10');
    expect(milestone.taskUsd).toBeCloseTo(4.25);
    expect(milestone.plannerUsd).toBeCloseTo(1.15);
    const items = await total('items:1');
    expect(items.taskUsd).toBeCloseTo(3.125);
    expect(items.plannerUsd).toBe(0);
    expect((await total('backlog:3')).personMessages).toBe(1);
  });

  it('keeps the all-time figures as FactsRepository counts them', async () => {
    const facts = db.app.get(FactsRepository);
    const firstTry = await facts.firstTry();
    const epics = await facts.epics();
    const all = await total('all');

    expect(firstTry).toEqual({ merged: 3, firstTry: 1 });
    expect({ merged: all.merged, firstTry: all.firstTry }).toEqual(firstTry);
    expect(all.epicsMerged).toBe(epics.epicCount);
    expect(all.epicUsd / all.epicsMerged).toBeCloseTo(epics.averageEpicUsd);
    expect(all.mergedTaskUsd / all.merged).toBeCloseTo(epics.averageTaskUsd);
    expect(all.epicTasks).toBe(epics.priciest?.tasks);
    expect(all.epicReturns).toBe(epics.priciest?.returns);
    expect({ key: all.priciestEpicKey, usd: all.priciestEpicUsd }).toEqual({
      key: epics.priciest?.key,
      usd: epics.priciest?.usd,
    });
    expect(epics.taskCount).toBe(3);
  });

  it.each([0, -330, 60])(
    'keeps quarter rows whose %i-minute day and hour buckets are what the counting gives',
    async (tzOffset) => {
      const read = await db.app.get(StatsRepository).counted(null);
      // A turn still open is counted at its creation today; its quarter row is added when it ends.
      const open = await data.query<{ id: number }[]>(
        `SELECT id FROM backlog_turns WHERE finished_at IS NULL AND status IN ('running', 'waiting')`,
      );
      const counted = { ...read, turns: read.turns.filter((turn) => !open.some(({ id }) => id === turn.id)) };
      for (const unit of ['day', 'hour'] as const) {
        const kept = new Map<string, { usd: number; returns: number; merged: number }>();
        for (const row of await db.app.get(FigureReads).quarters({ ...RANGE, tzOffset, unit })) {
          const bucket = kept.get(row.key) ?? { usd: 0, returns: 0, merged: 0 };
          bucket.usd += row.usd;
          bucket.returns += Object.values(row.returns).reduce((sum, count) => sum + count, 0);
          bucket.merged += row.merged;
          kept.set(row.key, bucket);
        }
        const counting = bucketsOf(counted, { ...RANGE, tzOffset, unit }).filter(
          (bucket) => bucket.usd + bucket.returns + bucket.merged > 0,
        );

        expect(counting.length).toBeGreaterThan(1);
        const keptBuckets = [...kept].filter(([, bucket]) => bucket.usd + bucket.returns + bucket.merged > 0);
        expect(keptBuckets.map(([key]) => key).sort()).toEqual(counting.map((bucket) => bucket.key).sort());
        for (const bucket of counting) {
          expect(kept.get(bucket.key)?.usd).toBeCloseTo(bucket.usd);
          expect(kept.get(bucket.key)).toMatchObject({ returns: bucket.returns, merged: bucket.merged });
        }
      }
    },
  );

  it('keeps the tokens, agent time, visits and people of the quarters as the rows hold them', async () => {
    const stats = db.app.get(StatsRepository);
    const counted = await stats.counted(null);
    const quarters = await db.app.get(FigureReads).quarters({ ...RANGE, tzOffset: 0, unit: 'day' });
    const sum = (rows: typeof quarters, pick: (row: (typeof quarters)[number]) => number) =>
      rows.reduce((total, row) => total + pick(row), 0);
    const ofRuns = quarters.filter((row) => row.step !== 'Backlog planner');
    const [steps] = await data.query<{ duration: number; visits: number }[]>(
      'SELECT SUM(duration_ms) AS duration, COUNT(*) AS visits FROM step_stats',
    );

    expect(sum(ofRuns, (row) => row.tokensIn)).toBe(counted.steps.reduce((total, row) => total + row.tokensIn, 0));
    expect(sum(ofRuns, (row) => row.tokensOut)).toBe(counted.steps.reduce((total, row) => total + row.tokensOut, 0));
    expect(sum(quarters, (row) => row.agentMs)).toBe(steps.duration);
    expect(sum(quarters, (row) => row.visits)).toBe(steps.visits);
    expect(sum(quarters, (row) => row.personMessages)).toBe(personMessagesOf(await stats.read(null), null));
    expect(
      quarters
        .filter((row) => row.step === 'Backlog planner')
        .map((row) => [row.milestoneId, row.runtime, row.model, row.effort]),
    ).toEqual([
      [null, 'claude', 'm', 'high'],
      [10, 'claude', 'm', 'high'],
    ]);
    const [planner] = await data.query<{ usd: number }[]>(
      `SELECT COALESCE(SUM(usd), 0) AS usd FROM figure_quarters WHERE step = 'Backlog planner'`,
    );
    expect(planner.usd).toBeCloseTo(1.5);
  });

  it('keeps the endings and the reasons of the returns in their quarters', async () => {
    const quarters = await db.app.get(FigureReads).quarters({ ...RANGE, tzOffset: 0, unit: 'day' });
    const sum = (pick: (row: (typeof quarters)[number]) => number) =>
      quarters.reduce((total, row) => total + pick(row), 0);
    const reasons = quarters.reduce<Record<string, number>>((all, row) => {
      for (const [key, count] of Object.entries(row.reasons)) all[key] = (all[key] ?? 0) + count;
      return all;
    }, {});

    expect({
      merged: sum((row) => row.merged),
      closed: sum((row) => row.closed),
      failed: sum((row) => row.failed),
      firstTry: sum((row) => row.firstTry),
      caught: sum((row) => row.caughtAndFixed),
    }).toEqual({ merged: 3, closed: 1, failed: 1, firstTry: 2, caught: 4 });
    expect(reasons['["implement","required checks failed","test"]']).toBe(1);
    expect(reasons['["review","review_quality,review_security"]']).toBe(1);
    expect(sum((row) => row.limits['failed|idle'] ?? 0)).toBe(1);
    expect(quarters.map((row) => row.ciReturns).filter((counts) => counts.only).length).toBe(1);
  });

  it('leaves the requirements of a run unset', async () => {
    const rows = await data.query<{ requirements_met: number | null; requirements_total: number | null }[]>(
      'SELECT requirements_met, requirements_total FROM runs',
    );
    expect(rows.every((row) => row.requirements_met === null && row.requirements_total === null)).toBe(true);
    expect((await total('all')).requirementsTotal).toBe(0);
  });
});

describe('fillKeptFigures on an empty database', () => {
  it('leaves the tables empty', async () => {
    const own = await repositoryDatabase();
    try {
      const data = own.app.get(DataSource);
      await data.transaction((manager) => fillKeptFigures(manager));
      const counts = await data.query<{ n: number }[]>(
        `SELECT (SELECT COUNT(*) FROM figure_quarters) + (SELECT COUNT(*) FROM figure_totals) + (SELECT COUNT(*) FROM chat_spend) AS n`,
      );
      expect(counts[0].n).toBe(0);
    } finally {
      await own.close();
    }
  });
});

describe('fillKeptFigures on rows whose time is no date', () => {
  it('leaves their figures out of the quarters and keeps them in the totals', async () => {
    const own = await repositoryDatabase();
    try {
      const data = own.app.get(DataSource);
      const stored = await data.getRepository(RunEntity).save({
        key: 'odd',
        status: 'done',
        currentStep: 'done',
        runtime: 'claude',
        codeHost: '',
        createdAt: 'not a time',
        updatedAt: 'not a time',
        spentUsd: 2,
        backlogId: 1,
      });
      await data.query(
        `INSERT INTO step_stats (run_id, step, attempt, started_at, finished_at, duration_ms, status, usd)
         VALUES ($1, 'implement', 1, 'not a time', 'not a time', 5, 'done', 2)`,
        [stored.id],
      );

      await data.transaction((manager) => fillKeptFigures(manager));

      const quarters = await data.query<{ n: number }[]>('SELECT COUNT(*) AS n FROM figure_quarters');
      const [totals] = await own.app.get(FigureReads).totals(['backlog:1']);
      expect(quarters[0].n).toBe(0);
      expect(totals).toMatchObject({ taskUsd: 2, activeMs: 5 });
    } finally {
      await own.close();
    }
  });
});
