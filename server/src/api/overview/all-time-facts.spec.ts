import { DataSource } from 'typeorm';
import { backgroundWork } from '../../core/runtime/background-work';
import { RunEntity } from '../../history/entities';
import { DocumentRepository } from '../../history/documents/document.repository';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { addOutcomeChange } from '../../history/kept-figures/run-outcome';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { meterDatabase } from '../database-meter.spec-helpers';
import { AllTimeFactsService } from './all-time-facts';

type Db = Awaited<ReturnType<typeof repositoryDatabase>>;

const OPEN = {
  status: 'running',
  state: 'working',
  mergeOutcome: null,
  doneAt: null,
  endedAt: null,
  requirementsMet: null,
  requirementsTotal: null,
};
const MERGED = JSON.stringify({ merged: { repo: { sha: 'abc', by: 'ada', at: '2026-11-10T09:00:00.000Z' } } });

/** A merged run that holds the figures its writers kept, with its merge kept as its writer keeps it. */
async function mergedRun(db: Db, key: string, extra: Partial<RunEntity> = {}): Promise<RunEntity> {
  const data = db.app.get(DataSource);
  const run = await data.getRepository(RunEntity).save({
    key,
    title: '',
    status: 'done',
    currentStep: 'done',
    runtime: 'claude',
    codeHost: '',
    createdAt: '2026-11-09T00:00:00.000Z',
    updatedAt: '2026-11-10T01:00:00.000Z',
    doneAt: '2026-11-10T01:00:00.000Z',
    state: 'done',
    mergeOutcome: MERGED,
    ...extra,
  } as Partial<RunEntity>);
  await data.transaction((manager) => addOutcomeChange(manager, run.id, OPEN));
  return run;
}

async function withService(body: (service: AllTimeFactsService, db: Db) => Promise<void>): Promise<void> {
  const db = await repositoryDatabase();
  try {
    await body(new AllTimeFactsService(db.app.get(FigureReads)), db);
  } finally {
    await db.close();
  }
}

/** The runs' rows, read on each call as the caller of the service holds them. */
async function allTimeOf(service: AllTimeFactsService, db: Db) {
  return service.of(await db.app.get(FigureReads).runRows(null));
}

describe('AllTimeFactsService', () => {
  it('gives zero figures and no epic before any run merged', () =>
    withService(async (service, db) => {
      const facts = await allTimeOf(service, db);

      expect(facts.firstTry).toEqual({ merged: 0, firstTry: 0 });
      expect(facts.epics).toEqual({ epicCount: 0, taskCount: 0, averageEpicUsd: 0, averageTaskUsd: 0, priciest: null });
      expect(facts.times).toEqual({ taskMs: null, epicMs: null });
    }));

  it('works the median task time out of the active time of the tasks merged, leaving out a task with none', () =>
    withService(async (service, db) => {
      for (const [key, activeMs] of [
        ['a', 1000],
        ['b', 3000],
        ['c', 0],
      ] as const) {
        await mergedRun(db, key, { activeMs });
      }

      expect((await allTimeOf(service, db)).times).toEqual({ taskMs: 2000, epicMs: null });
    }));

  it('shows a merge between two calls in the next answer, with nothing counted in between', () =>
    withService(async (service, db) => {
      await mergedRun(db, 'a', { spentUsd: 2 });
      const first = await allTimeOf(service, db);
      await mergedRun(db, 'b', { spentUsd: 4, returns: 1 });
      const second = await allTimeOf(service, db);

      expect(first.firstTry).toEqual({ merged: 1, firstTry: 1 });
      expect(second.firstTry).toEqual({ merged: 2, firstTry: 1 });
      expect(second.epics).toMatchObject({ taskCount: 2, averageTaskUsd: 3 });
    }));

  it('gives the epics merged: their average cost, and the priciest with its title, tasks, returns and times', () =>
    withService(async (service, db) => {
      const data = db.app.get(DataSource);
      const epics: [string, number][] = [
        ['cheap', 1],
        ['pricey', 5],
      ];
      for (const [key, usd] of epics) {
        const epic = await data.getRepository(RunEntity).save({
          key,
          title: key === 'pricey' ? 'The big one' : '',
          status: 'running',
          currentStep: 'implement',
          runtime: 'claude',
          codeHost: '',
          createdAt: '2026-11-09T00:00:00.000Z',
          updatedAt: '2026-11-09T00:00:00.000Z',
          spentUsd: 1,
        } as Partial<RunEntity>);
        const child = (suffix: string, extra: Partial<RunEntity>) =>
          mergedRun(db, `${key}-${suffix}`, { parentRunId: epic.id, spentUsd: usd - 1, ...extra });
        await child('a', { returns: key === 'pricey' ? 2 : 0 });
        await child('skipped', { mergeOutcome: null, spentUsd: 0 });
        await data.getRepository(RunEntity).update({ id: epic.id }, { subtasksUsd: usd - 1, subtasksReturns: 2 });
        await data
          .getRepository(RunEntity)
          .update(
            { id: epic.id },
            { status: 'done', state: 'done', mergeOutcome: MERGED, doneAt: '2026-11-10T12:00:00.000Z', returns: 1 },
          );
        await data.transaction((manager) => addOutcomeChange(manager, epic.id, OPEN));
      }

      const { epics: found, times } = await allTimeOf(service, db);

      expect(found).toMatchObject({ epicCount: 2, averageEpicUsd: 3 });
      expect(found.priciest).toEqual({
        key: 'pricey',
        title: 'The big one',
        tasks: 1,
        createdAt: '2026-11-09T00:00:00.000Z',
        doneAt: '2026-11-10T12:00:00.000Z',
        returns: 3,
        usd: 5,
      });
      expect(times.epicMs).toBe(36 * 3_600_000);
    }));

  it('reads only the all totals: no run row, call, step or loop row and no brief', () =>
    withService(async (service, db) => {
      const run = await mergedRun(db, 'task', { spentUsd: 1, activeMs: 2000 });
      await db.app.get(DocumentRepository).putDocument(run, 'brief', 'THE-BRIEF-TEXT');
      // What the stored document set off in the background ends before the meter starts.
      await backgroundWork.settled();
      const runs = await db.app.get(FigureReads).runRows(null);
      const meter = meterDatabase(db.app.get(DataSource));

      const { result, sources, strings } = await meter.measure(() => service.of(runs));

      expect(sources.filter((source) => /agent_exchanges|step_stats|loop_events|documents/.test(source))).toEqual([]);
      expect(sources.filter((source) => /figure_totals/.test(source))).toHaveLength(1);
      expect(sources.filter((source) => /\bsubtasks_usd AS\b/.test(source))).toEqual([]);
      expect(strings.filter((text) => text.includes('THE-BRIEF-TEXT'))).toEqual([]);
      expect(result.times.taskMs).toBe(2000);
    }));
});
