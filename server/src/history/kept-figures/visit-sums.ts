import type { EntityManager } from 'typeorm';
import { write } from '../database/raw-query';

/** The step rows a function works on: these ids, or every row. */
type VisitScope = number[] | 'all';

function inScope(scope: VisitScope, column: string): { where: string; params: { ids: number[] } } {
  return scope === 'all'
    ? { where: '1 = 1', params: { ids: [] } }
    : { where: `${column} IN (:...ids)`, params: { ids: scope } };
}

/** Links to each visit in scope every call row of its attempt that no visit holds. A ping stays unlinked. */
export async function holdAttemptCalls(manager: EntityManager, scope: VisitScope): Promise<void> {
  if (scope !== 'all' && scope.length === 0) return;
  const { where, params } = inScope(scope, 's.id');
  await write(
    manager,
    `UPDATE agent_exchanges SET step_stat_id = (
       SELECT s.id FROM step_stats s
       WHERE s.attempt_id = agent_exchanges.attempt_id AND ${where}
       ORDER BY s.id LIMIT 1
     )
     WHERE step_stat_id = 0 AND kind <> 'ping' AND attempt_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM step_stats s WHERE s.attempt_id = agent_exchanges.attempt_id AND ${where}
     )`,
    params,
  );
}

/** Writes each visit's money and tokens from every call row it holds, and its report time from those but the helpers. */
export async function writeVisitSums(manager: EntityManager, scope: VisitScope): Promise<void> {
  if (scope !== 'all' && scope.length === 0) return;
  const { where, params } = inScope(scope, 'id');
  const sum = (expression: string, rows = '1 = 1') =>
    `COALESCE((SELECT SUM(${expression}) FROM agent_exchanges e WHERE e.step_stat_id = step_stats.id AND ${rows}), 0)`;
  await write(
    manager,
    `UPDATE step_stats SET
       usd = ${sum('e.own_usd')},
       tokens_in = ${sum('e.input_tokens + e.cache_read_tokens + e.cache_write_tokens')},
       tokens_out = ${sum('e.output_tokens')},
       report_ms = ${sum('e.duration_ms', "e.kind <> 'helper'")}
     WHERE ${where}`,
    params,
  );
}
