import type { EntityManager } from 'typeorm';
import { activeMsOfRuns } from '../runs/reads/run-durations';
import { NON_RETURN_COUNTERS } from '../visits/loop-detail';

/** Sets each run's kept figures to the sums of its call, step and loop rows, and marks those rows kept. */
export async function recountRuns(manager: EntityManager, runIds: number[] | 'all'): Promise<void> {
  if (runIds !== 'all' && runIds.length === 0) return;
  const scope = (column: string) => (runIds === 'all' ? '1 = 1' : `${column} IN (${runIds.map(() => '?').join(', ')})`);
  const ids = runIds === 'all' ? [] : runIds;
  const active = await activeMsOfRuns(manager, runIds === 'all' ? undefined : runIds);
  const runs: { id: number }[] = await manager.query(`SELECT id FROM runs WHERE ${scope('id')}`, ids);
  const calls = (expression: string) =>
    `COALESCE((SELECT SUM(${expression}) FROM agent_exchanges e WHERE e.run_key = runs.key), 0)`;
  const peak = (column: string) => `COALESCE((SELECT MAX(s.${column}) FROM step_stats s WHERE s.run_id = runs.id), 0)`;
  const notReturn = NON_RETURN_COUNTERS.map(() => '?').join(', ');
  await manager.query(
    `UPDATE runs SET
       spent_usd = ${calls('e.own_usd')},
       tokens = ${calls('e.input_tokens + e.cache_read_tokens + e.cache_write_tokens + e.output_tokens')},
       cpu_peak = ${peak('cpu_peak')},
       mem_peak = ${peak('mem_peak')},
       returns = (SELECT COUNT(*) FROM loop_events l WHERE l.run_id = runs.id AND l.counter NOT IN (${notReturn}))
     WHERE ${scope('id')}`,
    [...NON_RETURN_COUNTERS, ...ids],
  );
  for (const run of runs) {
    await manager.query(`UPDATE runs SET active_ms = ? WHERE id = ?`, [active.get(run.id) ?? 0, run.id]);
  }
  await manager.query(
    `UPDATE agent_exchanges SET kept = 1 WHERE run_key IN (SELECT key FROM runs WHERE ${scope('id')})`,
    ids,
  );
  await manager.query(`UPDATE step_stats SET kept = 1 WHERE ${scope('run_id')}`, ids);
  await manager.query(`UPDATE loop_events SET kept = 1 WHERE ${scope('run_id')}`, ids);
}
