import 'reflect-metadata';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { DoneFigures } from '../api/overview/done-figures';
import { seedAcceptedMilestone, seedFinished } from './finished-runs.spec-helpers';
import { RunListRows } from '../api/run-queries/run-list/rows';
import { RunCommandsService } from '../api/run-commands/run-commands.service';
import { Clock } from '../core/clock';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { readFinalFigures, type FinalFigures } from '../history/figures/final-figures';
import { FinalFiguresStore } from '../history/figures/final-figures.store';
import { writeRunState } from '../history/run-state';
import { RunEntity } from '../history/runs/run.entity';
import { RunRepository } from '../history/runs/run.repository';
import { EtaHistoryRepository } from '../history/stats/eta-history.repository';
import { StepStatEntity } from '../history/stats/step-stat.entity';
import { backgroundWork } from '../core/runtime/background-work';
import { LiveHub } from '../live/live.hub';
import { backlogQueriesOn } from '../pipeline/backlog/queries.spec-helpers';
import { EtaSummary } from '../pipeline/eta-summary';
import { createTestApp, type TestApp } from './test-app';

type App = TestApp['app'];

const MERGED = { merged: { shop: { sha: null, by: null, at: '2026-02-02T10:00:00.000Z', url: null } } };

async function withApp(body: (app: App, test: TestApp) => Promise<void>): Promise<void> {
  const test = await createTestApp({ root: await mkdtemp(join(tmpdir(), 'swarmloop-final-figures-')) });
  try {
    await body(test.app, test);
  } finally {
    await test.close();
  }
}

/** An epic with two subtasks and a plain run, done with their spend; a run still running; and a backlog that lists them. */
async function seedScenario(app: App): Promise<void> {
  await seedFinished(app as never, 'epic-1', { at: '2026-02-01T10:00:00.000Z', usd: 1, returns: 1 });
  await seedFinished(app as never, 'epic-1-a', { at: '2026-02-01T09:00:00.000Z', parent: 'epic-1', usd: 2 });
  await seedFinished(app as never, 'epic-1-b', { at: '2026-02-01T09:30:00.000Z', parent: 'epic-1', usd: 3 });
  await seedFinished(app as never, 'plain-1', { at: '2026-02-02T10:00:00.000Z', usd: 4, returns: 2 });
  const runs = app.get(RunRepository);
  await runs.openWaiting('open-1', '/target');
  await seedCall(app.get(AgentCallRepository), { runKey: 'open-1', usd: 0.5 });
  await runs.change('open-1', (run) => writeRunState(run, { status: 'running', currentStep: 'implement' }));
  await runs.change('epic-1', (run) => {
    run.epicAt = '2026-01-01T00:00:00.000Z';
  });
  await seedAcceptedMilestone(app as never, 'shop', 1, ['epic-1', 'plain-1', 'open-1']);
  await backgroundWork.settled();
}

const storedOf = async (app: App, key: string) =>
  readFinalFigures(await app.get(DataSource).getRepository(RunEntity).findOneByOrFail({ key }));

/** The figures of a done run stored now: they exist and leave out what the run's columns keep. */
function expectNoKeptFigures(figures: FinalFigures | null): void {
  expect(figures).not.toBeNull();
  for (const field of ['usd', 'durationMs', 'returns']) expect(figures).not.toHaveProperty(field);
}

/** The done runs of the accepted milestone `shop/1`: the cost and returns of the milestone, summed over its done runs and their subtasks. */
const MILESTONE_RUNS = ['epic-1', 'epic-1-a', 'epic-1-b', 'plain-1'];

/** What every view shows of the runs' cost, read now. */
async function costsShown(app: App) {
  const page = await backlogQueriesOn(app, app.get(Clock)).view('shop', 'all');
  const figures = await new DoneFigures(app.get(RunRepository), app.get(FinalFiguresStore)).of(MILESTONE_RUNS);
  const list = (await app.get(RunListRows).read()).view.runs;
  return {
    page: Object.fromEntries(page.tasks.map((task) => [task.runKey, task.usd])),
    list: Object.fromEntries(list.map((run) => [run.key, run.epic?.usd ?? run.usd])),
    milestone: {
      usd: MILESTONE_RUNS.reduce((sum, key) => sum + (figures.get(key)?.usd ?? 0), 0),
      fixes: MILESTONE_RUNS.reduce((sum, key) => sum + (figures.get(key)?.returns ?? 0), 0),
    },
  };
}

describe('the final figures of a run', () => {
  it('are stored when a run is done, equal to those worked out fresh, and every view shows them', () =>
    withApp(async (app) => {
      await seedScenario(app);
      const keys = ['epic-1', 'epic-1-a', 'epic-1-b', 'plain-1'];
      const stored = await Promise.all(keys.map((key) => storedOf(app, key)));
      for (const figures of stored) expectNoKeptFigures(figures);
      expect(await storedOf(app, 'open-1')).toBeNull();

      await app
        .get(DataSource)
        .query(
          `UPDATE runs SET final_figures = NULL WHERE key IN (${keys.map((_, index) => `$${index + 1}`).join(',')})`,
          keys,
        );
      const runs = await Promise.all(keys.map((key) => app.get(RunRepository).findRun(key) as Promise<RunEntity>));
      const fresh = await app.get(FinalFiguresStore).of(runs);
      expect(keys.map((key) => fresh.get(key))).toEqual(stored);

      // A row stored before holds the three, and what they say is not shown: the columns are.
      const old = { usd: 90, elapsedMs: 0, durationMs: 1_000, returns: 9, mergeRequests: [], steps: [], waits: [] };
      await app
        .get(DataSource)
        .query(`UPDATE runs SET final_figures = $1 WHERE key = 'plain-1'`, [JSON.stringify(old)]);

      const shown = await costsShown(app);
      expect(shown.page).toMatchObject({ 'epic-1': 6, 'plain-1': 4, 'open-1': 0.5 });
      expect(shown.list).toMatchObject({ 'epic-1': 6, 'epic-1-a': 2, 'plain-1': 4, 'open-1': 0.5 });
      expect(shown.milestone).toEqual({ usd: 10, fixes: 3 });
      expect(await app.get(EtaSummary).table()).toBeDefined();
    }));

  it('are cleared when Replay sends a done run back, views show its live figures, and new ones come when it is done again', () =>
    withApp(async (app, test) => {
      await seedScenario(app);
      const runs = app.get(RunRepository);
      jest.spyOn(test.pipeline, 'startDetached').mockResolvedValue({ exitCode: 0, message: 'started' });
      const plain = (await runs.findRun('plain-1'))!;
      await app.get(DataSource).getRepository(StepStatEntity).insert({
        runId: plain.id,
        step: 'implement',
        attempt: 1,
        startedAt: '2026-02-02T08:00:00.000Z',
        stepStartedAt: null,
        finishedAt: '2026-02-02T09:00:00.000Z',
        durationMs: 3_600_000,
        status: 'done',
      });
      await app.get(DataSource).query(`UPDATE runs SET final_figures = NULL WHERE key = 'plain-1'`);
      app.get(LiveHub).changed({ kind: 'run', key: 'plain-1', columns: ['finalFigures'] });
      await test.settled();
      const etas = app.get(EtaSummary);
      const freshTable = async () => {
        const fresh = new EtaSummary(app.get(EtaHistoryRepository), app.get(FinalFiguresStore));
        try {
          return await fresh.table();
        } finally {
          fresh.onModuleDestroy();
        }
      };
      // plain-1 is a backlog task: its samples end at its merge at 10:00, two hours after its implement began at 08:00.
      expect((await etas.table()).plain.steps.implement).toEqual([7_200_000]);
      expect(await etas.table()).toEqual(await freshTable());

      await app.get(RunCommandsService).replay('plain-1', 'implement', 'Once more');
      expect((await runs.findRun('plain-1'))?.status).toBe('waiting');
      expect(await storedOf(app, 'plain-1')).toBeNull();
      await test.settled();
      expect((await etas.table()).plain.steps.implement).toBeUndefined();
      expect(await etas.table()).toEqual(await freshTable());
      await seedCall(app.get(AgentCallRepository), { runKey: 'plain-1', usd: 3 });
      expect((await costsShown(app)).list['plain-1']).toBe(7);

      await runs.change('plain-1', (run) => writeRunState(run, { status: 'done', merge: MERGED }));
      await test.settled();

      expectNoKeptFigures(await storedOf(app, 'plain-1'));
      const shown = await costsShown(app);
      expect(shown.page['plain-1']).toBe(7);
      expect(shown.milestone).toMatchObject({ usd: 13 });
      expect((await etas.table()).plain.steps.implement).toEqual([7_200_000]);
      expect(await etas.table()).toEqual(await freshTable());
    }));
});
