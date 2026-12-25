import type { EntityManager } from 'typeorm';
import { write } from '../database/raw-query';

/**
 * Adds a run whose `done_at` was just set to the runs the checks report pass has not looked at, once, in the caller's
 * transaction. Only a run of a backlog is added, its own or a part of one: the pass looks at no other, and the list
 * holds nothing the pass would never take off.
 */
export async function addPendingRun(manager: EntityManager, runId: number, at: string): Promise<void> {
  await write(
    manager,
    `INSERT INTO checks_pending_runs (run_id, created_at)
     SELECT run.id, :at FROM runs run
     WHERE run.id = :runId
       AND (run.backlog_id IS NOT NULL
         OR run.parent_run_id IN (SELECT task.id FROM runs task WHERE task.backlog_id IS NOT NULL))
     ON CONFLICT (run_id) DO NOTHING`,
    { runId, at },
  );
}
