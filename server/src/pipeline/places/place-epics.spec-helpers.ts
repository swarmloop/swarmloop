import { DataSource } from 'typeorm';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { RunEntity } from '../../history/entities';
import type { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RunRepository } from '../../history/runs/run.repository';

type Db = Awaited<ReturnType<typeof repositoryDatabase>>;

/** The row of an epic `key` that waits between its passes: its pass is due, so a place can be kept for it. */
export async function dueEpic(db: Db, key: string): Promise<void> {
  await db.app.get(RunRepository).openWaiting(key, '/target');
  await db.app
    .get(DataSource)
    .getRepository(RunEntity)
    .update(
      { key },
      {
        currentStep: 'implement',
        state: 'waiting',
        stateReason: JSON.stringify({ code: ERROR_CODES.SUBTASK_WAITING, message: 'subtasks' }),
      },
    );
}

/** The epic `key` starts its pass, which holds no place: it works, so its pass is not due. */
export async function epicWorks(db: Db, key: string): Promise<void> {
  await db.app
    .get(DataSource)
    .getRepository(RunEntity)
    .update({ key }, { state: 'working', stateReason: null, runner: 'split' });
}
