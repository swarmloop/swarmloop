import { Logger } from '@nestjs/common';
import { getDataSourceToken } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { STEPS } from '../../contract/steps/steps';
import { SERVER_INSTANCE } from '../../core/runtime/server-instance';
import { ResourceSampleEntity, StepStatEntity, AgentExchangeEntity, DocumentEntity } from '../entities';
import { FINISHED_ROW } from '../stats/finished';
import { repositoryDatabase, repositoryVisit } from '../repository.spec-helpers';
import { refusedAsBusy } from '../commands/run-busy';
import { RunRepository } from './run.repository';
import { VisitRepository } from '../visits/visit.repository';

async function setup() {
  const database = await repositoryDatabase();
  const runs = database.app.get(RunRepository);
  const visits = database.app.get(VisitRepository);
  const dataSource = database.app.get<DataSource>(getDataSourceToken());
  return { database, runs, visits, dataSource };
}

/** The rows of the visit tables: a step's rows count visits only, since a run's own write may store an unfinished row. */
async function rowCounts(dataSource: DataSource): Promise<number[]> {
  const visits = await dataSource.getRepository(StepStatEntity).count({ where: FINISHED_ROW });
  const others = [DocumentEntity, ResourceSampleEntity, AgentExchangeEntity];
  return [visits, ...(await Promise.all(others.map((entity) => dataSource.getRepository(entity).count())))];
}

/** The unfinished rows of a run, as step and status, oldest first: what a run's own writes leave open. */
async function openRowsOf(dataSource: DataSource, runId: number) {
  return dataSource.query<{ step: string; status: string }[]>(
    'SELECT step, status FROM step_stats WHERE run_id = $1 AND finished_at IS NULL ORDER BY id',
    [runId],
  );
}

describe('run attempts', () => {
  it('lets one of two concurrent claims of a new key win', async () => {
    const { database, runs } = await setup();
    try {
      const results = await Promise.allSettled([runs.claim('A-1', 'research'), runs.claim('A-1', 'research')]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const lost = results.find((result) => result.status === 'rejected');
      const reason = (lost as PromiseRejectedResult).reason as Error;
      expect(refusedAsBusy(reason)).toBe(true);
      expect(reason.message).toBe('A-1 is already running');
    } finally {
      await database.close();
    }
  });

  it('lets one of two concurrent claims of an existing run win', async () => {
    const { database, runs } = await setup();
    try {
      const run = await runs.openWaiting('A-2', '/tmp/a');
      const results = await Promise.allSettled([runs.claim('A-2', 'research'), runs.claim('A-2', 'research')]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const lost = results.find((result) => result.status === 'rejected');
      const reason = (lost as PromiseRejectedResult).reason as Error;
      expect(refusedAsBusy(reason)).toBe(true);
      expect(reason.message).toBe('A-2 is already running');
      const claimed = await runs.findRun('A-2');
      expect(claimed).toMatchObject({ status: 'running', revision: run.revision + 1, ownerInstance: SERVER_INSTANCE });
      expect(claimed?.activeAttempt).toEqual(expect.any(String));
    } finally {
      await database.close();
    }
  });

  it('stores one visit when an attempt is finalized twice, and never writes a kept figure from the copy', async () => {
    const { database, runs, visits, dataSource } = await setup();
    try {
      const run = await runs.begin('A-3', 'code-review');
      const attemptId = run.activeAttempt as string;
      run.agentCalls = 2;
      run.spentUsd = 1.5;
      run.status = 'done';
      const first = await visits.finalize(attemptId, run, repositoryVisit());
      const openAfterFirst = await openRowsOf(dataSource, run.id);
      const second = await visits.finalize(attemptId, run, repositoryVisit());
      expect(second?.id).toBe(first?.id);
      expect(await dataSource.getRepository(StepStatEntity).count({ where: FINISHED_ROW })).toBe(1);
      // The repeated end leaves the unfinished rows of the first end as they are, and adds none.
      expect(await openRowsOf(dataSource, run.id)).toEqual(openAfterFirst);
      // The begin of code-review wrote done for each step before it; the run's own step's visit is stored, not open.
      expect(openAfterFirst).toEqual(STEPS.slice(0, STEPS.indexOf('code-review')).map((step) => ({ step, status: 'done' })));
      expect(await runs.findRun('A-3')).toMatchObject({
        status: 'done',
        agentCalls: 2,
        spentUsd: 0,
        ownerPid: null,
        stepStartedAt: null,
        activeAttempt: null,
        revision: 1,
      });
      expect(run.activeAttempt).toBeNull();
    } finally {
      await database.close();
    }
  });

  it('keeps no visit row when a write of the finalize fails', async () => {
    const { database, runs, visits, dataSource } = await setup();
    try {
      const run = await runs.begin('A-4', 'code-review');
      const before = await runs.findRun('A-4');
      const openBefore = await openRowsOf(dataSource, before?.id as number);
      run.status = 'done';
      const visit = repositoryVisit();
      visit.document = { kind: 'review_report', fileName: 'report.md', body: null as never };
      await expect(visits.finalize(run.activeAttempt, run, visit)).rejects.toThrow();
      expect(await rowCounts(dataSource)).toEqual([0, 0, 0, 0]);
      expect(await openRowsOf(dataSource, before?.id as number)).toEqual(openBefore);
      expect(await runs.findRun('A-4')).toEqual(before);
    } finally {
      await database.close();
    }
  });

  it('leaves the run alone for a stale finalize and returns its current state', async () => {
    const { database, runs, visits, dataSource } = await setup();
    try {
      const stale = await runs.begin('A-5', 'code-review');
      const staleAttempt = stale.activeAttempt as string;
      await dataSource.getRepository('RunEntity').update({ key: 'A-5' }, { status: 'waiting', activeAttempt: null });
      const current = await runs.begin('A-5', 'qa');
      const openBefore = await openRowsOf(dataSource, current.id);
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      stale.status = 'done';
      const result = await visits.finalize(staleAttempt, stale, repositoryVisit());
      expect(result).toBeNull();
      expect(warn).toHaveBeenCalledWith(`stale attempt ${staleAttempt} of A-5`);
      expect(await rowCounts(dataSource)).toEqual([0, 0, 0, 0]);
      expect(await openRowsOf(dataSource, current.id)).toEqual(openBefore);
      expect(await runs.findRun('A-5')).toEqual(current);
      expect(stale).toMatchObject({ status: 'running', currentStep: 'qa', activeAttempt: current.activeAttempt });
      warn.mockRestore();
    } finally {
      await database.close();
    }
  });

  it('holds a run of this instance while an attempt is active, and releases it on finalize', async () => {
    const { database, runs, visits } = await setup();
    try {
      const run = await runs.begin('A-6', 'research');
      run.ownerPid = null;
      expect(runs.held(run)).toBe(true);
      run.ownerInstance = 'another-instance';
      expect(runs.held(run)).toBe(false);
      run.ownerInstance = SERVER_INSTANCE;
      run.status = 'running';
      await visits.finalize(run.activeAttempt, run, repositoryVisit());
      expect(runs.held(run)).toBe(false);
    } finally {
      await database.close();
    }
  });
});
