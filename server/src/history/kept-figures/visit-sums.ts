import type { EntityManager } from 'typeorm';
import { rows, write } from '../database/raw-query';
import { addActiveVisit, EMPTY_ACTIVE_PARTS, toDurationParts } from '../runs/reads/active-duration';
import type { ActiveParts } from '../runs/reads/active-duration';
import type { StepStatEntity } from '../entities';
import { addToParent, addToQuarter, addToTotals, agentWorkOf, limitKey, runScope } from './figure-writes';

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

/**
 * Adds what a stored visit adds to the kept figures, in the visit's transaction and without reading the run's other
 * step rows: its time to the run's active time by the incremental rule, its time to the run's checks time for a checks
 * visit and to its CI time for a pipeline visit, its shell edits and its agent to the run, its active time to
 * the epic and to the scope totals, and its money, tokens, agent time and limit to the quarter row of its finish.
 * A limited launch is a visit and a limit, but no agent visit, whatever it named or spent.
 * Money and tokens reach the scope totals only through the call writer. The row holds the sums of its calls.
 */
export async function keepVisitFigures(manager: EntityManager, stat: StepStatEntity): Promise<void> {
  const [run] = await rows<{ activeParts: ActiveParts | null; parentRunId: number | null; runtime: string }>(
    manager,
    `SELECT active_parts AS "activeParts", parent_run_id AS "parentRunId", runtime FROM runs WHERE id = :runId`,
    { runId: stat.runId },
  );
  const runtime = stat.runtime || run.runtime;
  const [part] = toDurationParts([stat], new Map([[stat.id, stat.reportMs]]));
  const { addedMs, parts } = addActiveVisit(run.activeParts ?? EMPTY_ACTIVE_PARTS, part);
  await write(
    manager,
    `UPDATE runs SET active_ms = active_ms + :addedMs, active_parts = CAST(:parts AS jsonb),
       checks_ms = checks_ms + :checksMs, ci_ms = ci_ms + :ciMs,
       shell_edits = shell_edits + :shellEdits,
       runtimes = CASE WHEN runtimes @> CAST(:ran AS jsonb) THEN runtimes ELSE runtimes || CAST(:ran AS jsonb) END
     WHERE id = :runId`,
    {
      addedMs,
      parts: JSON.stringify(parts),
      checksMs: stat.step === 'checks' ? stat.durationMs : 0,
      ciMs: stat.step === 'pipeline' ? stat.durationMs : 0,
      shellEdits: stat.shellEdits,
      ran: JSON.stringify([runtime]),
      runId: stat.runId,
    },
  );
  if (run.parentRunId !== null) {
    await addToParent(manager, run.parentRunId, { usd: 0, tokens: 0, returns: 0, activeMs: addedMs });
  }
  const scope = await runScope(manager, stat.runId);
  await addToTotals(manager, scope.scopes, { activeMs: addedMs });
  await addToQuarter(
    manager,
    stat.finishedAt,
    {
      backlogId: scope.backlogId,
      milestoneId: scope.milestoneId,
      step: stat.step,
      runtime,
      model: stat.model ?? '',
      effort: stat.effort ?? '',
    },
    {
      usd: stat.usd,
      tokensIn: stat.tokensIn,
      tokensOut: stat.tokensOut,
      agentMs: stat.durationMs,
      ...agentWorkOf(stat),
      visits: 1,
      activeMs: addedMs,
      limits: { [limitKey(stat.status, stat.killReason)]: 1 },
    },
  );
}
