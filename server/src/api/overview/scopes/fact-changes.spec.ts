import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { WAITS_FOR_YOU } from '../../../contract/views/eta';
import type { ReadinessItem } from '../../../contract/views/readiness';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { BacklogSummaryReads } from '../../../history/backlog/summary-reads';
import { RunEntity } from '../../../history/entities';
import { FigureReads } from '../../../history/kept-figures/figure-reads';
import { UnitReads } from '../../../history/kept-figures/units/unit-reads';
import { emptyChange, type BacklogChange, type WatchChange } from '../../../live/change';
import { taskFiguresOn } from '../../../pipeline/backlog/queries.spec-helpers';
import type { ReadinessService } from '../../../readiness/readiness.service';
import { seededBoot } from '../../runs-boot.spec-helpers';
import {
  NOW,
  backlogFactsOn,
  plannedSeed,
  seedMilestone,
  seedMilestoneOf,
  seedRun,
  seedTurn,
  spend,
} from '../overview.spec-helpers';
import { BacklogFacts } from './backlog-facts';
import { milestoneCostsOf } from './fact-changes';

type App = Awaited<ReturnType<typeof seededBoot>>;

const DAY = '2026-11-09T08:00:00.000Z';
const FAILING: ReadinessItem = {
  id: 'docker',
  status: 'fail',
  line: 'No docker',
  short: 'No docker',
  action: 'Start it',
};

interface World {
  app: App;
  data: DataSource;
  shop: { backlogId: number; milestoneId: number };
  later: number;
  blog: { backlogId: number; milestoneId: number };
  /** The task runs and their parts, by key. */
  runs: Map<string, RunEntity>;
}

/** Two backlogs: shop with an active and a queued milestone and the tasks a and b, each with a part; blog with c. */
async function seedWorld(app: App): Promise<World> {
  const data = app.get(DataSource);
  const shop = await seedMilestone(app);
  const later = await seedMilestoneOf(app, shop.backlogId, 2, 'queued');
  const blog = await seedMilestone(app, { name: 'blog' });
  const runs = new Map<string, RunEntity>();
  const task = (backlog: { backlogId: number; milestoneId: number }, slug: string, position: number) => ({
    ...backlog,
    slug,
    position,
  });
  const store = async (key: string, backlog: { backlogId: number; milestoneId: number }, position: number) =>
    runs.set(key, await seedRun(data, { key, createdAt: DAY, task: task(backlog, key, position) }));
  await store('a', shop, 1);
  await store('b', shop, 2);
  await store('c', blog, 1);
  for (const key of ['a', 'b']) {
    runs.set(`${key}-part`, await seedRun(data, { key: `${key}-part`, createdAt: DAY, parent: runs.get(key)!.id }));
  }
  await spend(app, runs.get('a-part')!, 0.5, DAY);
  return { app, data, shop, later, blog, runs };
}

async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-fact-changes-')));
  try {
    await body(await seedWorld(app));
  } finally {
    await app.close();
  }
}

/** Facts over the app whose readiness report is `items`, and fails once `broken`. */
function factsWithReadiness(app: App) {
  const stub = {
    items: [] as ReadinessItem[],
    broken: false,
    facts: undefined as unknown as BacklogFacts,
  };
  const readiness = {
    report: async () => {
      if (stub.broken) throw new Error('readiness read');
      return { items: [...stub.items], changedAt: null };
    },
  } as unknown as ReadinessService;
  stub.facts = new BacklogFacts(
    app.get(BacklogRepository),
    app.get(BacklogSummaryReads),
    taskFiguresOn(app, new FakeClock(NOW)),
    readiness,
    app.get(FigureReads),
    app.get(UnitReads),
  );
  return stub;
}

const run = (key: string, ...columns: string[]): WatchChange => ({ kind: 'run', key, columns });
const backlog = (name: string, change: Partial<BacklogChange>): BacklogChange => ({ ...emptyChange(name), ...change });

/**
 * Reads the facts, makes the write, applies the changes and expects the held facts to equal a fresh read, which
 * must differ from the first read: the write is one the facts show.
 */
async function expectHeldToEqualFresh(
  { app }: World,
  write: () => Promise<void>,
  changes: WatchChange[],
  backlogChanges: BacklogChange[] = [],
  readiness: ReadinessItem[] = [],
): Promise<void> {
  const clock = new FakeClock(NOW);
  const facts = backlogFactsOn(app, clock, readiness);
  const before = await facts.reread();
  await write();

  const held = await facts.apply(changes, backlogChanges);

  const fresh = await backlogFactsOn(app, clock, readiness).reread();
  expect(held).toEqual(fresh);
  expect(before).not.toEqual(fresh);
}

describe('BacklogFacts.apply', () => {
  describe("a run's figures", () => {
    it('lays the costs the spend of the run adds over the held ones', () =>
      withWorld(async (world) => {
        const { app, runs } = world;
        await expectHeldToEqualFresh(world, () => spend(app, runs.get('a-part')!, 1.25, DAY), [
          run('a-part', 'spentUsd', 'activeMs'),
        ]);
      }));

    it('reads no backlog, milestone, main event, merge or readiness item for it', () =>
      withWorld(async ({ app, runs }) => {
        const stub = factsWithReadiness(app);
        const before = await stub.facts.reread();
        const backlogs = app.get(BacklogRepository);
        const refused = () => Promise.reject(new Error('read again'));
        backlogs.listBacklogs = refused;
        backlogs.findBacklog = refused;
        backlogs.allMilestones = refused;
        backlogs.milestones = refused;
        backlogs.latestMainEvents = refused;
        backlogs.lastMerges = refused;
        stub.broken = true;
        await spend(app, runs.get('a-part')!, 1.25, DAY);

        const held = await stub.facts.apply([run('a-part', 'spentUsd', 'activeMs')], []);

        expect(held.costs).not.toEqual(before.costs);
        // What the database counted over the runs is the same: a spend moves no merged run.
        expect(held).toEqual({ ...before, costs: held.costs, totals: held.totals });
        expect(held.milestoneFigures).toEqual(before.milestoneFigures);
        // The kept costs are worked out from the totals rows it holds.
        expect(milestoneCostsOf(held.totals, held.milestones)).toEqual(held.costs);
      }));
  });

  describe('a run that only changes state', () => {
    it('does not count the runs again: no run ended, so the held counts stand', () =>
      withWorld(async ({ app }) => {
        const stub = factsWithReadiness(app);
        const before = await stub.facts.reread();
        app.get(UnitReads).of = () => Promise.reject(new Error('counted again'));

        const held = await stub.facts.apply([run('a', 'state')], []);

        expect(held.milestoneFigures).toEqual(before.milestoneFigures);
        expect(held.settled).toBe(before.settled);
      }));
  });

  describe('a merge, an estimate and a removed run', () => {
    it('reads the last merges and the estimates again for a merge', () =>
      withWorld(async (world) => {
        const merged = JSON.stringify({ merged: { repo: { sha: 'abc', by: 'ada', at: '2026-11-10T09:00:00.000Z' } } });
        await expectHeldToEqualFresh(world, async () => {
          await world.data.getRepository(RunEntity).update(
            { key: 'a' },
            {
              status: 'done',
              state: 'done',
              currentStep: 'done',
              doneAt: '2026-11-10T09:00:00.000Z',
              mergeOutcome: merged,
            },
          );
        }, [run('a', 'mergeOutcome', 'doneAt')]);
      }));

    it('reads the estimates again for a write of the stored estimate', () =>
      withWorld(async (world) => {
        const eta = JSON.stringify(WAITS_FOR_YOU);
        await expectHeldToEqualFresh(world, async () => {
          await world.data.getRepository(RunEntity).update({ key: 'a' }, { eta });
        }, [run('a', 'eta')]);
      }));

    it('drops the rows of a removed run and of its parts', () =>
      withWorld(async (world) => {
        await expectHeldToEqualFresh(world, async () => {
          await world.data.getRepository(RunEntity).delete({ key: 'b-part' });
          await world.data.getRepository(RunEntity).delete({ key: 'b' });
        }, [{ kind: 'removed', key: 'b' }]);
      }));
  });

  describe('a removed merged task that the held task rows do not hold', () => {
    it('drops it from the settled groups and the milestone figures by the scope the change carries', () =>
      withWorld(async (world) => {
        const { app, data, shop } = world;
        const accepted = await seedMilestoneOf(app, shop.backlogId, 3, 'accepted');
        await seedRun(data, {
          key: 'old',
          createdAt: DAY,
          mergedAt: '2026-11-09T09:00:00.000Z',
          task: { backlogId: shop.backlogId, milestoneId: accepted, slug: 'old', position: 1 },
        });
        await expectHeldToEqualFresh(world, async () => {
          await data.getRepository(RunEntity).delete({ key: 'old' });
        }, [{ kind: 'removed', key: 'old', scope: [{ milestoneId: accepted, backlogId: shop.backlogId }] }]);
      }));
  });

  describe('a task that moves', () => {
    it('brings the rows of its parts again when it moves to another milestone', () =>
      withWorld(async (world) => {
        await expectHeldToEqualFresh(world, async () => {
          await world.data.getRepository(RunEntity).update({ key: 'a' }, { milestoneId: world.later });
        }, [run('a', 'milestoneId')]);
      }));

    it('brings the rows of its parts again when it moves to another backlog', () =>
      withWorld(async (world) => {
        await expectHeldToEqualFresh(world, async () => {
          await world.data
            .getRepository(RunEntity)
            .update({ key: 'a' }, { backlogId: world.blog.backlogId, milestoneId: world.blog.milestoneId });
        }, [run('a', 'backlogId', 'milestoneId')]);
      }));
  });

  describe('a backlog change', () => {
    it('reads the record again when it names its own', () =>
      withWorld(async (world) => {
        await expectHeldToEqualFresh(
          world,
          async () => {
            await world.app.get(BacklogRepository).saveBacklog({
              id: world.shop.backlogId,
              name: 'shop',
              owner: 'ada',
              repositories: ['repo'],
              mergeMode: 'green',
              paused: true,
              createdAt: '2026-11-01T00:00:00.000Z',
            });
          },
          [],
          [backlog('shop', { own: true })],
        );
      }));

    it('reads the milestones, their tasks and their costs again when it names milestones', () =>
      withWorld(async (world) => {
        const { app, shop } = world;
        await expectHeldToEqualFresh(
          world,
          async () => {
            const backlogs = app.get(BacklogRepository);
            const queued = (await backlogs.milestones(shop.backlogId)).find(({ number }) => number === 2)!;
            await backlogs.saveMilestone({ ...queued, title: 'Renamed', status: 'active' });
            const added = await seedMilestoneOf(app, shop.backlogId, 3, 'queued');
            await seedTurn(app, { ...shop, milestoneId: added, usd: 0.5, finishedAt: '2026-11-10T09:00:00.000Z' });
            await world.data.getRepository(RunEntity).update({ key: 'b' }, { milestoneId: added });
          },
          [],
          [backlog('shop', { milestones: [1, 2, 3] })],
        );
      }));

    it('drops a milestone that was deleted with its tasks', () =>
      withWorld(async (world) => {
        const { app, shop } = world;
        const backlogs = app.get(BacklogRepository);
        const queued = (await backlogs.milestones(shop.backlogId)).find(({ number }) => number === 2)!;
        const own = (await backlogs.tasks(shop.backlogId)).filter((task) => task.milestoneId === queued.id);
        await expectHeldToEqualFresh(
          world,
          async () => {
            await backlogs.deleteTasks(own.map((task) => task.id as number));
            await backlogs.deleteMilestone(queued.id as number);
          },
          [],
          [backlog('shop', { milestones: [2], removedTasks: own.map((task) => task.slug) })],
        );
      }));

    it('reads the rows of a task saved, and of a task moved to another milestone with its parts', () =>
      withWorld(async (world) => {
        const { data, shop } = world;
        await expectHeldToEqualFresh(
          world,
          async () => {
            await seedRun(
              data,
              plannedSeed({ key: 'new', createdAt: DAY, task: { ...shop, slug: 'new', position: 3 } }),
            );
            await data.getRepository(RunEntity).update({ key: 'a' }, { milestoneId: world.later });
          },
          [],
          [backlog('shop', { tasks: ['new', 'a'], milestones: [1, 2] })],
        );
      }));

    it('drops the rows of a task deleted and of its parts', () =>
      withWorld(async (world) => {
        await expectHeldToEqualFresh(
          world,
          async () => {
            await world.data.getRepository(RunEntity).delete({ key: 'b-part' });
            await world.data.getRepository(RunEntity).delete({ key: 'b' });
          },
          [],
          [backlog('shop', { removedTasks: ['b'], milestones: [1] })],
        );
      }));

    it('reads the main events again when it added events, and keeps those of the other backlogs once', () =>
      withWorld(async (world) => {
        await world.app
          .get(BacklogRepository)
          .recordEvent(world.blog.backlogId, 'blog-red', 'main-red', { repository: 'repo' });
        await expectHeldToEqualFresh(
          world,
          async () => {
            await world.app
              .get(BacklogRepository)
              .recordEvent(world.shop.backlogId, 'k1', 'main-red', { repository: 'repo' });
          },
          [],
          [backlog('shop', { events: 1 })],
        );
      }));

    it('reads a backlog the held facts do not have whole', () =>
      withWorld(async (world) => {
        const clock = new FakeClock(NOW);
        const facts = backlogFactsOn(world.app, clock);
        await facts.reread();
        const added = await seedMilestone(world.app, { name: 'docs' });
        await seedRun(world.data, { key: 'd', createdAt: DAY, task: { ...added, slug: 'd', position: 1 } });

        const held = await facts.apply([], [backlog('docs', { own: true })]);

        expect(held).toEqual(await backlogFactsOn(world.app, clock).reread());
        expect(held.backlogs.map(({ name }) => name)).toEqual(['shop', 'blog', 'docs']);
      }));
  });

  it('takes the items of a readiness rebuild', () =>
    withWorld(async ({ app }) => {
      const stub = factsWithReadiness(app);
      const before = await stub.facts.reread();
      stub.items = [FAILING];

      const held = await stub.facts.apply([{ kind: 'items', ids: ['docker'] }], []);

      expect(before.readiness).toEqual([]);
      expect(held).toEqual({ ...before, readiness: [FAILING] });
    }));
});
