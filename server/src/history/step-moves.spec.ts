import { FlowEntity, RunEntity, StepStatEntity } from './entities';
import { followRun, setOpenStatus } from './step-status';
import { database, openOf, run, visitRow } from './step-status.spec-helpers';

const BEFORE = '2026-01-01T00:00:00.000Z';
const REBASED = '2026-01-01T01:00:00.000Z';
const AFTER = '2026-01-01T02:00:00.000Z';

describe('a move back after a rebase', () => {
  async function moveFromChecks(
    key: string,
    checksFinishedAt: string,
    to = 'implement',
  ): Promise<Record<string, string>> {
    const { db, data } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run(key, { currentStep: 'checks' }) as RunEntity);
      await data
        .getRepository(StepStatEntity)
        .save({ ...visitRow(saved.id, 'checks', 'done'), finishedAt: checksFinishedAt });
      await data.getRepository(FlowEntity).save({
        runId: saved.id,
        phases: '["implementation","checks","code-review","ci"]',
        fromStep: 'checks',
        cause: 'rebase',
        createdAt: REBASED,
      });
      await data.transaction(async (manager) => {
        // The rebase started the run at checks: its row holds the waiting run, and the step has an older visit.
        await setOpenStatus(manager, saved.id, 'checks', 'waiting');
        await followRun(
          manager,
          { status: 'waiting', currentStep: 'checks', activeAttempt: null },
          { ...saved, currentStep: to, status: 'running' },
        );
      });
      return await openOf(data, saved.id);
    } finally {
      await db.close();
    }
  }

  it('reads checks again when its visit ended before the rebase, so the run has not checked since', async () => {
    expect((await moveFromChecks('run-back-again', BEFORE))['checks']).toBe('again');
  });

  it('reads checks again when the run moves forward past it before it has run since the rebase', async () => {
    expect((await moveFromChecks('run-forward-again', BEFORE, 'pipeline'))['checks']).toBe('again');
  });

  it('reads checks done when its visit ended after the rebase', async () => {
    expect((await moveFromChecks('run-back-done', AFTER))['checks']).toBe('done');
  });
});
