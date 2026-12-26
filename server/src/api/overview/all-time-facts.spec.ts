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

describe('AllTimeFactsService', () => {
  it('gives zero figures and no epic before any run merged', () =>
    withService(async (service) => {
      const facts = await service.of();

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

      expect((await service.of()).times).toEqual({ taskMs: 2000, epicMs: null });
    }));

  it('shows a merge between two calls in the next answer, with nothing counted in between', () =>
    withService(async (service, db) => {
      await mergedRun(db, 'a', { spentUsd: 2 });
      const first = await service.of();
      await mergedRun(db, 'b', { spentUsd: 4, returns: 1 });
      const second = await service.of();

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

      const { epics: found, times } = await service.of();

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
      const meter = meterDatabase(db.app.get(DataSource));

      const { result, sources, strings } = await meter.measure(() => service.of());

      expect(sources.filter((source) => /agent_exchanges|step_stats|loop_events|documents/.test(source))).toEqual([]);
      expect(sources.filter((source) => /figure_totals/.test(source))).toHaveLength(1);
      expect(sources.filter((source) => /\bsubtasks_usd AS\b/.test(source))).toEqual([]);
      expect(strings.filter((text) => text.includes('THE-BRIEF-TEXT'))).toEqual([]);
      expect(result.times.taskMs).toBe(2000);
    }));
});
