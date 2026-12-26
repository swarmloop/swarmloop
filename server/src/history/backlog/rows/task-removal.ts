import { In, type EntityManager } from 'typeorm';
import { FlowEntity, RunEntity } from '../../entities';
import { moveSettledCounts } from '../../kept-figures/units/settled-counts';
import { dependencies } from './task-reads';

/**
 * Deletes the task runs it is given, as read in this transaction: their settled counts, dependency rows, flows and
 * runs, in a fixed number of statements however many there are.
 */
export async function deleteTaskRows(manager: EntityManager, runs: readonly RunEntity[]): Promise<void> {
  if (runs.length === 0) return;
  const ids = runs.map(({ id }) => id);
  await moveSettledCounts(
    manager,
    runs.map((run) => ({ before: run, after: null })),
  );
  await dependencies(manager).removeRuns(ids);
  await manager.delete(FlowEntity, { runId: In(ids) });
  await manager.delete(RunEntity, ids);
}
