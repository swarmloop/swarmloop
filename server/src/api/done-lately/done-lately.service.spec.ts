import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { writeRunState } from '../../history/run-state';
import { FinalFiguresStore } from '../../history/figures/final-figures.store';
import { RunEntity } from '../../history/runs/run.entity';
import { RunRepository } from '../../history/runs/run.repository';
import { DONE_SHOWN } from '../../contract/views/overview/done';
import { Clock } from '../../core/clock';
import { PhaseTimes } from '../../core/output/phase-times';
import { backlogQueriesOn } from '../../pipeline/backlog/queries.spec-helpers';
import { DoneFigures } from './done-figures';
import { RunListRows } from '../run-queries/run-list/rows';
import { DoneLatelyController } from './done-lately.controller';
import { doneLately, seedAcceptedMilestone, seedFinished, seedFinishedList } from './done-lately.spec-helpers';
import { meterDatabase } from '../database-meter.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';

type App = Awaited<ReturnType<typeof seededBoot>>;

async function withApp(body: (app: App) => Promise<void>): Promise<void> {
  const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-done-lately-')));
  try {
    await body(app);
  } finally {
    await app.close();
  }
}

/** The items the service answers for what is seeded. */
async function itemsOf(app: App) {
  const { service, close } = doneLately(app);
  try {
    return await service.latest();
  } finally {
    await close();
  }
}

describe('DoneLatelyService', () => {
  it('answers five items of 300 finished runs in finish order, with the milestone once and each cost from the log', () =>
    withApp(async (app) => {
      await seedFinishedList(app, 300);

      const items = await itemsOf(app);

      expect(items.map((item) => item.key)).toEqual(['created-first', 'shop/1', 'epic-1', 'plain-293', 'plain-292']);
      expect(items.map((item) => item.usd)).toEqual([9, 7, 6, 0.5, 0.5]);
      const milestone = items[1];
      expect(milestone).toMatchObject({
        milestone: true,
        link: { backlog: 'shop' },
        runKeys: ['task-a', 'task-b', 'task-c'],
        durationMs: 6 * 3_600_000,
      });
      expect(milestone.run.key).toBe('task-c');
      expect(items.filter((item) => item.key.startsWith('task-'))).toEqual([]);
      expect(items[2]).toMatchObject({ milestone: false, link: { run: 'epic-1' }, runKeys: ['epic-1'] });
    }));

  it('counts the tasks of each item and the returns of its runs and their subtasks, and no merge-watch line', () =>
    withApp(async (app) => {
      await seedFinishedList(app, 12, { 'epic-1': 1, 'epic-1-a': 2, 'task-b': 3 });
      await seedFinished(app, 'solo-epic', { at: '2026-02-11T00:00:00.000Z' });
      await seedFinished(app, 'solo-epic-a', { at: '2026-02-11T00:00:00.000Z', parent: 'solo-epic' });

      const items = await itemsOf(app);
      const by = (key: string) => items.find((item) => item.key === key);

      expect(by('epic-1')).toMatchObject({ kind: 'epic', tasks: 2, fixes: 3 });
      expect(by('solo-epic')).toMatchObject({ kind: 'epic', tasks: 1 });
      expect(by('shop/1')).toMatchObject({ kind: 'milestone', tasks: 3, fixes: 3 });
      expect(by('created-first')).toMatchObject({ kind: 'task', tasks: 1, fixes: 0 });
    }));

  it('picks by finish time, not creation order, and not by later unrelated activity', () =>
    withApp(async (app) => {
      await seedFinished(app, 'new-created', {
        at: '2026-01-02T00:00:00.000Z',
        createdAt: '2026-01-05T00:00:00.000Z',
      });
      await seedFinished(app, 'old-created', {
        at: '2026-01-04T00:00:00.000Z',
        createdAt: '2025-12-01T00:00:00.000Z',
        updatedAt: '2025-12-02T00:00:00.000Z',
      });

      expect((await itemsOf(app)).map((item) => item.key)).toEqual(['old-created', 'new-created']);
    }));

  it('finds a run finished lately beyond the first page of the list', () =>
    withApp(async (app) => {
      for (let index = 0; index < 25; index++) {
        await seedFinished(app, `early-${index}`, { at: '2026-01-01T00:00:00.000Z' });
      }
      await seedFinished(app, 'late-1', { at: '2026-02-01T00:00:00.000Z', createdAt: '2025-01-01T00:00:00.000Z' });

      expect((await itemsOf(app))[0].key).toBe('late-1');
    }));

  it('finds a run finished last that was created first, past the fifth page', () =>
    withApp(async (app) => {
      for (let index = 0; index < 110; index++) {
        await seedFinished(app, `early-${index}`, { at: '2026-01-01T00:00:00.000Z' });
      }
      await seedFinished(app, 'first-made', { at: '2026-03-01T00:00:00.000Z', createdAt: '2024-01-01T00:00:00.000Z' });

      expect((await itemsOf(app))[0].key).toBe('first-made');
    }));

  it('shows a done epic taking from its start to its done time, though it or a subtask was updated later, and a task its working time', () =>
    withApp(async (app) => {
      await seedFinished(app, 'epic', {
        at: '2026-03-01T10:00:00.000Z',
        createdAt: '2026-03-01T08:00:00.000Z',
        updatedAt: '2026-03-01T16:00:00.000Z',
      });
      await seedFinished(app, 'epic-a', {
        at: '2026-03-01T09:30:00.000Z',
        createdAt: '2026-03-01T08:30:00.000Z',
        updatedAt: '2026-03-01T18:00:00.000Z',
        parent: 'epic',
      });

      const [item] = await itemsOf(app);

      expect(item).toMatchObject({ key: 'epic', kind: 'epic', durationMs: 2 * 3_600_000 });
    }));

  it('shows an accepted milestone once, with its cost, returns and elapsed time, and not its task runs', () =>
    withApp(async (app) => {
      await seedFinished(app, 'task-a', {
        at: '2026-03-01T10:00:00.000Z',
        createdAt: '2026-03-01T08:00:00.000Z',
        usd: 2,
      });
      await seedFinished(app, 'task-b', {
        at: '2026-03-01T12:00:00.000Z',
        createdAt: '2026-03-01T09:00:00.000Z',
        usd: 3,
      });
      await seedAcceptedMilestone(app, 'shop', 3, ['task-a', 'task-b', 'task-b']);

      const items = await itemsOf(app);

      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        key: 'shop/3',
        title: 'Checkout',
        link: { backlog: 'shop' },
        runKeys: ['task-a', 'task-b'],
        durationMs: 4 * 3_600_000,
        usd: 5,
        milestone: true,
      });
    }));

  it('answers the same items from the route as from the service', () =>
    withApp(async (app) => {
      await seedFinishedList(app, 12);
      const { service, close } = doneLately(app);
      try {
        expect(await new DoneLatelyController(service).list()).toEqual(await service.latest());
      } finally {
        await close();
      }
    }));

  it('runs the same number of statements for 30 and for 300 finished runs, and answers at most five items', async () => {
    const counts: number[] = [];
    for (const total of [30, 300]) {
      await withApp(async (app) => {
        const meter = meterDatabase(app.get(DataSource));
        await seedFinishedList(app, total);
        const { service, close } = doneLately(app);
        try {
          await service.latest();
          const read = await meter.measure(() => service.latest());
          expect(read.result.length).toBeLessThanOrEqual(DONE_SHOWN);
          counts.push(read.statements);
          expect(read.sources.filter((source) => /loop_events|agent_exchanges/.test(source))).toEqual([]);
        } finally {
          await close();
        }
      });
    }

    expect(counts[0]).toBeGreaterThan(0);
    expect(counts[1]).toBe(counts[0]);
  }, 60_000);

  it('names the reads of a live update as phases of its line', () =>
    withApp(async (app) => {
      await seedFinishedList(app, 12);
      const { service, rows, close } = doneLately(app);
      try {
        const phases = new PhaseTimes(app.get(Clock));

        await service.fromView((await rows.read()).view, phases);

        expect(phases.line().replace(/ \d+ ms/g, '')).toBe(
          'done lately milestones, done lately runs, done lately figures',
        );
      } finally {
        await close();
      }
    }));

  it('reads the accepted milestones with the keys of their started runs and no description', () =>
    withApp(async (app) => {
      const meter = meterDatabase(app.get(DataSource));
      await seedFinishedList(app, 12);

      const read = await meter.measure(() => backlogQueriesOn(app, app.get(Clock)).acceptedMilestones());

      expect(read.result).toEqual([
        { backlog: 'shop', number: 1, title: 'Checkout', runKeys: ['task-a', 'task-b', 'task-c'] },
      ]);
      expect(read.sources.length).toBeGreaterThan(0);
      expect(read.sources.filter((source) => /prompt|goal/i.test(source))).toEqual([]);
    }));

  it("takes the cost and returns of finished items from their runs' columns, for an old stored row too: no log is read", () =>
    withApp(async (app) => {
      const meter = meterDatabase(app.get(DataSource));
      await seedFinishedList(app, 12, { 'epic-1': 1, 'task-b': 3 });
      const { service, rows, close } = doneLately(app);
      try {
        const { view } = await rows.read();
        const first = await service.fromView(view);
        const old = JSON.stringify({
          usd: 99,
          elapsedMs: 0,
          durationMs: 1,
          returns: 9,
          mergeRequests: [],
          steps: [],
          waits: [],
        });
        for (const key of ['epic-1', 'epic-1-a', 'task-b']) {
          await app.get(DataSource).getRepository(RunEntity).update({ key }, { finalFigures: old });
        }

        const second = await meter.measure(() => service.fromView(view));

        expect(second.sources.filter((source) => /loop_events|agent_exchanges/.test(source))).toEqual([]);
        expect(second.result).toEqual(first);
      } finally {
        await close();
      }
    }));

  it('reads the log for a subtask that is not done, and shows its cost now', () =>
    withApp(async (app) => {
      await seedFinishedList(app, 12);
      const { service, rows, close } = doneLately(app);
      try {
        const costOfEpic = async () =>
          (await service.fromView((await rows.read()).view)).find((item) => item.key === 'epic-1')?.usd;
        expect(await costOfEpic()).toBe(6);

        await app.get(RunRepository).change('epic-1-a', (run) => writeRunState(run, { status: 'running' }));
        await seedCall(app.get(AgentCallRepository), { runKey: 'epic-1-a', usd: 5 });

        expect(await costOfEpic()).toBe(11);
        expect((await app.get(RunRepository).findRun('epic-1-a'))?.finalFigures).toBeNull();
      } finally {
        await close();
      }
    }));

  it('takes the cost and returns of a run that is not done from the figures kept on its row, not from the logs', () =>
    withApp(async (app) => {
      await app.get(RunRepository).openWaiting('open-1', '/t');
      await seedCall(app.get(AgentCallRepository), { runKey: 'open-1', usd: 1 });
      await app.get(DataSource).getRepository(RunEntity).update({ key: 'open-1' }, { spentUsd: 7.25, returns: 4 });
      const figures = new DoneFigures(app.get(RunRepository), app.get(FinalFiguresStore));

      const answer = await figures.of(['open-1', 'unknown']);

      expect(answer.get('open-1')).toEqual({ usd: 7.25, returns: 4, mergeRequest: null });
      expect(answer.get('unknown')).toEqual({ usd: 0, returns: 0, mergeRequest: null });
    }));

  it('carries the first merge request link of each run item, and none for a milestone line or a run without one', () =>
    withApp(async (app) => {
      const link = 'https://host/web/-/merge_requests/4';
      await seedFinished(app, 'with-link', { at: '2026-03-04T10:00:00.000Z', mergeRequest: link });
      await seedFinished(app, 'epic', { at: '2026-03-03T10:00:00.000Z', mergeRequest: link });
      await seedFinished(app, 'epic-a', { at: '2026-03-03T09:00:00.000Z', parent: 'epic' });
      await seedFinished(app, 'no-link', { at: '2026-03-02T10:00:00.000Z' });
      await seedFinished(app, 'milestone-task', { at: '2026-03-01T10:00:00.000Z', mergeRequest: link });
      await seedAcceptedMilestone(app, 'shop', 3, ['milestone-task']);

      const items = await itemsOf(app);

      expect(items.map((item) => [item.key, item.kind, item.mergeRequest])).toEqual([
        ['with-link', 'task', link],
        ['epic', 'epic', link],
        ['no-link', 'task', null],
        ['shop/3', 'milestone', null],
      ]);
    }));

  it('gives the accepted milestones with the items as the baseline, and answers which of some milestones are accepted', () =>
    withApp(async (app) => {
      await seedFinished(app, 'task-a', { at: '2026-03-01T10:00:00.000Z' });
      await seedAcceptedMilestone(app, 'shop', 3, ['task-a']);
      const { service, close } = doneLately(app);
      try {
        const { view } = await app.get(RunListRows).read();

        const { items, accepted } = await service.baseline(view);

        expect(items.map((item) => item.key)).toEqual(['shop/3']);
        expect(accepted).toEqual(['shop/3']);
        expect(await service.acceptedAmong('shop', [2, 3, 4])).toEqual([3]);
        expect(await service.acceptedAmong('other', [3])).toEqual([]);
      } finally {
        await close();
      }
    }));
});
