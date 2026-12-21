import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import type { OverviewView, RunsView } from '../../../contract/api';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { backgroundWork } from '../../../core/runtime/background-work';
import { BacklogTurnEntity } from '../../../history/backlog/planner.entities';
import { RunEntity } from '../../../history/entities';
import { RunRepository } from '../../../history/runs/run.repository';
import { FactsRepository } from '../../../history/stats/facts.repository';
import { StatsRepository } from '../../../history/stats/stats.repository';
import { seededBoot } from '../../runs-boot.spec-helpers';
import { meterDatabase } from '../../database-meter.spec-helpers';
import { AllTimeFactsService } from '../all-time-facts';
import { NO_BACKLOGS, NOW, WARSAW, seedMilestone, seedRun, sendBack, spend } from '../overview.spec-helpers';
import { OverviewService } from '../overview.service';
import type { BacklogFacts } from '../scopes/backlog-facts';
import { KeptOverview, type OverviewQuery } from './kept-overview';

type App = Awaited<ReturnType<typeof seededBoot>>;

const VIEW = { runs: [] } as unknown as RunsView;
const QUERY = { range: 'week', tz: WARSAW } as const;
const DAY_MS = 86_400_000;

async function withApp(body: (app: App) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-kept-overview-')));
  try {
    await body(app);
  } finally {
    await app.close();
  }
}

/** A task that merged, a run that is working, an epic with one task, and an unfinished planner turn. */
async function seedFixture(app: App) {
  const data = app.get(DataSource);
  const { backlogId, milestoneId } = await seedMilestone(app);
  const solo = await seedRun(data, { key: 'solo', createdAt: '2026-11-08T09:00:00.000Z' });
  await spend(app, solo, 2, '2026-11-10T08:00:00.000Z');
  const epic = await seedRun(data, { key: 'epic', createdAt: '2026-11-08T09:00:00.000Z' });
  const task = await seedRun(data, { key: 'epic-a', createdAt: '2026-11-08T09:30:00.000Z', parent: epic.id });
  await spend(app, task, 1, '2026-11-09T08:00:00.000Z');
  const turns = data.getRepository(BacklogTurnEntity);
  await turns.insert({
    backlogId,
    milestoneId,
    turnKey: 'open',
    status: 'running',
    runtime: 'claude',
    model: 'm',
    usd: 0,
    finishedAt: null,
    createdAt: '2026-11-10T09:00:00.000Z',
  });
  return { solo, task, backlogId, milestoneId };
}

/** The keeper over the app, counting through `overview`, and the facts every answer is given. */
async function keeperOn(
  app: App,
  clock: FakeClock,
  wrap: (service: OverviewService) => OverviewService = (one) => one,
  query: OverviewQuery = QUERY,
) {
  const facts = await new AllTimeFactsService(app.get(FactsRepository)).of(VIEW);
  const stats = app.get(StatsRepository);
  const runs = app.get(RunRepository);
  const backlogs = { reread: async () => NO_BACKLOGS } as unknown as BacklogFacts;
  const overview = new OverviewService(
    clock,
    stats,
    { of: async () => facts } as unknown as AllTimeFactsService,
    backlogs,
  );
  const kept = new KeptOverview(clock, stats, wrap(overview));
  await kept.seed(query, await overview.figuresOf(query.range, query.tz), kept.begin());
  const answer = (): OverviewView | undefined => kept.figures(query)?.answer(VIEW, facts, NO_BACKLOGS, clock.now());
  const fresh = async (): Promise<OverviewView> =>
    (await overview.figuresOf(query.range, query.tz)).answer(VIEW, facts, NO_BACKLOGS, clock.now());
  return { kept, stats, runs, overview, answer, fresh };
}

async function facts(app: App) {
  return new AllTimeFactsService(app.get(FactsRepository)).of(VIEW);
}

function counted(kept: KeptOverview): Promise<void> {
  return new Promise((resolve) => {
    const stop = kept.onCounted(() => {
      stop();
      resolve();
    });
  });
}

describe('KeptOverview', () => {
  it('moves by a changed family in a fixed number of statements, none over every run, step, loop or turn', () =>
    withApp(async (app) => {
      await seedFixture(app);
      const meter = meterDatabase(app.get(DataSource));
      const { kept } = await keeperOn(app, new FakeClock(NOW));
      const data = app.get(DataSource);

      const before = await meter.measure(() => kept.move(['solo']));
      for (let index = 0; index < 15; index += 1) {
        const run = await seedRun(data, { key: `old-${index}`, createdAt: '2026-11-09T09:00:00.000Z' });
        await spend(app, run, 1, '2026-11-09T10:00:00.000Z');
        await sendBack(app, run, 'checks', '2026-11-09T11:00:00.000Z');
        await data.getRepository(BacklogTurnEntity).insert({
          backlogId: 1,
          milestoneId: 1,
          turnKey: `done-${index}`,
          status: 'done',
          runtime: 'claude',
          model: 'm',
          usd: 1,
          finishedAt: '2026-11-09T12:00:00.000Z',
          createdAt: '2026-11-09T12:00:00.000Z',
        });
      }
      const after = await meter.measure(() => kept.move(['solo']));

      expect(after.statements).toBe(before.statements);
      expect(after.statements).toBeGreaterThan(0);
      // The rows of runs, steps and loops are read by the family's keys and ids only; the turns by id, not over every turn.
      const bySource = (table: string) => after.sources.filter((source) => new RegExp(`FROM ${table}\\b`).test(source));
      expect(bySource('step_stats').every((source) => /run_id IN \(\$\d+\)/.test(source))).toBe(true);
      expect(bySource('loop_events').every((source) => /run_id IN \(\$\d+\)/.test(source))).toBe(true);
      expect(bySource('runs run').filter((source) => /key IN \(\$\d+\)/.test(source))).toHaveLength(1);
      expect(bySource('backlog_turns').every((source) => /id > \$\d+/.test(source))).toBe(true);
    }));

  it('reads nothing for a move with no key and no backlog change, and the turns and tasks only for a backlog change', () =>
    withApp(async (app) => {
      await seedFixture(app);
      const meter = meterDatabase(app.get(DataSource));
      const { kept, answer, fresh } = await keeperOn(app, new FakeClock(NOW));
      const turns = app.get(DataSource).getRepository(BacklogTurnEntity);
      await turns.update({ turnKey: 'open' }, { status: 'done', usd: 4, finishedAt: '2026-11-10T10:30:00.000Z' });

      const none = await meter.measure(() => kept.move([]));
      expect(none.statements).toBe(0);
      expect(answer()?.money.backlogPlanner).not.toBe(4);

      const backlog = await meter.measure(() => kept.move([], true));
      expect(backlog.statements).toBeGreaterThan(0);
      expect(backlog.sources.some((source) => /FROM backlog_turns\b/.test(source))).toBe(true);
      expect(answer()?.money.backlogPlanner).toBe(4);
      expect(answer()).toEqual(await fresh());
    }));

  it('answers as a fresh read after a step finished, a return, a merge and a planner turn that ended', () =>
    withApp(async (app) => {
      const { solo, task } = await seedFixture(app);
      const { kept, answer, fresh } = await keeperOn(app, new FakeClock(NOW));
      expect(answer()).toEqual(await fresh());

      await spend(app, solo, 3, '2026-11-10T09:00:00.000Z', 'code-review');
      await sendBack(app, task, 'checks', '2026-11-10T09:30:00.000Z');
      await app
        .get(DataSource)
        .getRepository(RunEntity)
        .update(
          { key: 'epic-a' },
          {
            status: 'done',
            state: 'done',
            doneAt: '2026-11-10T10:00:00.000Z',
            mergeOutcome: JSON.stringify({
              merged: { repo: { sha: 'abc', by: 'ada', at: '2026-11-10T10:00:00.000Z' } },
            }),
          },
        );
      await app
        .get(DataSource)
        .getRepository(BacklogTurnEntity)
        .update({ turnKey: 'open' }, { status: 'done', usd: 4, finishedAt: '2026-11-10T10:30:00.000Z' });

      await kept.move(['solo', 'epic-a'], true);

      expect(answer()).toEqual(await fresh());
      expect((answer() as OverviewView).money.reviewers).toBeGreaterThan(0);
      expect((answer() as OverviewView).money.backlogPlanner).toBe(4);
    }));

  it.each(['day', 'week', '30d', 'all'] as const)(
    'answers as a fresh read in every range after spends, a return, a merge, planner turns opened before and inside the range and a day change: %s',
    (range) =>
      withApp(async (app) => {
        const { solo, task, backlogId } = await seedFixture(app);
        const turns = app.get(DataSource).getRepository(BacklogTurnEntity);
        // A planner turn that began long before the day, the week and the 30 days, with no milestone, and is still running.
        const turn = (turnKey: string, createdAt: string) => ({
          backlogId,
          milestoneId: null,
          turnKey,
          status: 'running',
          runtime: 'claude',
          model: 'm',
          usd: 0,
          finishedAt: null,
          createdAt,
        });
        await turns.insert(turn('long-ago', '2026-10-01T09:00:00.000Z'));
        const clock = new FakeClock(NOW);
        const { kept, answer, fresh } = await keeperOn(app, clock, undefined, { range, tz: WARSAW });
        expect(answer()).toEqual(await fresh());

        await spend(app, solo, 3, '2026-11-10T09:00:00.000Z', 'code-review');
        await kept.move(['solo']);
        expect(answer()).toEqual(await fresh());

        await sendBack(app, task, 'checks', '2026-11-10T09:30:00.000Z');
        await kept.move(['epic-a']);
        expect(answer()).toEqual(await fresh());

        const mergedAt = '2026-11-10T10:00:00.000Z';
        await app
          .get(DataSource)
          .getRepository(RunEntity)
          .update(
            { key: 'epic-a' },
            {
              status: 'done',
              state: 'done',
              doneAt: mergedAt,
              mergeOutcome: JSON.stringify({ merged: { repo: { sha: 'abc', by: 'ada', at: mergedAt } } }),
            },
          );
        await kept.move(['epic-a']);
        expect(answer()).toEqual(await fresh());

        await turns.insert(turn('inside', '2026-11-10T10:10:00.000Z'));
        await kept.move([], true);
        expect(answer()).toEqual(await fresh());

        // Both turns end today with a cost, the one from before the range too.
        await turns.update({ turnKey: 'long-ago' }, { status: 'done', usd: 6, finishedAt: '2026-11-10T10:30:00.000Z' });
        await turns.update({ turnKey: 'inside' }, { status: 'done', usd: 2, finishedAt: '2026-11-10T10:45:00.000Z' });
        await kept.move([], true);
        expect(answer()).toEqual(await fresh());
        expect(answer()?.money.backlogPlanner).toBe(8);

        // The local day passes: the query is counted again, then a spend and a move.
        clock.advance(DAY_MS);
        const ended = counted(kept);
        await kept.move([]);
        await ended;
        expect(answer()).toEqual(await fresh());
        await spend(app, solo, 2, '2026-11-11T08:00:00.000Z');
        await kept.move(['solo']);
        expect(answer()).toEqual(await fresh());
      }),
  );

  it('counts a query whose local day passed on the tail, applies the keys that changed meanwhile and tells it ended', () =>
    withApp(async (app) => {
      const { solo } = await seedFixture(app);
      const clock = new FakeClock(NOW);
      let open!: () => void;
      const gate = new Promise<void>((resolve) => (open = resolve));
      let counts = 0;
      let gated = false;
      const { kept, answer, fresh } = await keeperOn(app, clock, (service) => {
        const figuresOf = service.figuresOf.bind(service);
        // The count reads, then waits: what changes while it waits is what `move` kept for it.
        service.figuresOf = async (range, tz) => {
          counts += 1;
          const figures = await figuresOf(range, tz);
          if (gated) await gate;
          return figures;
        };
        return service;
      });
      counts = 0;
      gated = true;
      clock.advance(DAY_MS);
      const ended = counted(kept);

      await kept.move([]);
      expect(kept.figures(QUERY)).toBeUndefined();
      await spend(app, solo, 7, '2026-11-11T08:00:00.000Z');
      await kept.move(['solo']);
      expect(kept.figures(QUERY)).toBeUndefined();
      open();
      await ended;

      expect(counts).toBe(1);
      expect(kept.figures(QUERY)?.day).toBe('2026-11-11');
      expect(answer()).toEqual(await fresh());

      // The next day's count ends by moving the kept figures to the day after: that move starts a count from inside it.
      let nested = false;
      kept.onCounted(() => {
        if (nested) return;
        nested = true;
        clock.advance(DAY_MS);
        void kept.move([]);
      });
      clock.advance(DAY_MS);
      await kept.move([]);
      await backgroundWork.settled();

      expect(kept.figures(QUERY)?.day).toBe('2026-11-13');
    }));

  it('keeps the keys of a move whose read failed for the next move, with the figures as they were', () =>
    withApp(async (app) => {
      const { solo } = await seedFixture(app);
      const clock = new FakeClock(NOW);
      const { kept, stats, answer, fresh } = await keeperOn(app, clock);
      const before = answer();
      await spend(app, solo, 5, '2026-11-10T09:00:00.000Z');
      const families = stats.families.bind(stats);
      stats.families = () => Promise.reject(new Error('database busy'));

      await kept.move(['solo']);
      expect(answer()).toEqual(before);

      stats.families = families;
      await kept.move([]);
      expect(answer()).toEqual(await fresh());
      expect(answer()).not.toEqual(before);
    }));

  it('moves figures just counted for a new socket by the keys that changed while they were counted', () =>
    withApp(async (app) => {
      const { solo } = await seedFixture(app);
      const clock = new FakeClock(NOW);
      const { kept, overview, fresh } = await keeperOn(app, clock);
      kept.drop(QUERY);
      const window = kept.begin();
      const counted = await overview.figuresOf(QUERY.range, QUERY.tz);
      await spend(app, solo, 6, '2026-11-10T09:00:00.000Z');
      await kept.move(['solo']);

      const seeded = await kept.seed(QUERY, counted, window);

      expect(seeded).toBe(kept.figures(QUERY));
      expect(seeded.answer(VIEW, await facts(app), NO_BACKLOGS, clock.now())).toEqual(await fresh());
    }));

  it('keeps the figures a query already has, which every change moved, in place of a count that began earlier', () =>
    withApp(async (app) => {
      const { solo } = await seedFixture(app);
      const { kept, overview } = await keeperOn(app, new FakeClock(NOW));
      const window = kept.begin();
      const counted = await overview.figuresOf(QUERY.range, QUERY.tz);
      const earlier = kept.figures(QUERY);
      await spend(app, solo, 6, '2026-11-10T09:00:00.000Z');
      await kept.move(['solo']);

      expect(await kept.seed(QUERY, counted, window)).toBe(earlier);
    }));

  it('forgets a dropped query', () =>
    withApp(async (app) => {
      const { kept } = await keeperOn(app, new FakeClock(NOW));

      kept.drop(QUERY);

      expect(kept.figures(QUERY)).toBeUndefined();
    }));
});
