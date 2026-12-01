import type { EntityManager } from 'typeorm';
import type { LoopEventEntity, StepStatEntity } from '../entities';
import type { DurationRows } from '../runs/run-durations';
import { placeholders } from '../database/sql-placeholders';

/** What a step read carries besides the step row: what tells a visit from a ping, and the times durations need. */
interface StepRowExtras {
  ping: 0 | 1;
  statId: number;
  callId: number;
  stepStartedAt: string | null;
  startedAt: string;
  reportMs: number | null;
}

export type StatsStepRow = Pick<
  StepStatEntity,
  | 'runId'
  | 'step'
  | 'model'
  | 'effort'
  | 'status'
  | 'killReason'
  | 'usd'
  | 'tokensIn'
  | 'tokensOut'
  | 'durationMs'
  | 'finishedAt'
  | 'shellEdits'
> & {
  /** The runtime the step ran on: its own, else its run's. */
  runtime: string;
  /** A keep-warm ping of the run: its cost counts, it is no visit and has no agent time. */
  ping?: true;
};

export type StatsLoopRow = Pick<LoopEventEntity, 'runId' | 'counter' | 'reason' | 'createdAt'> &
  Partial<Pick<LoopEventEntity, 'detail'>>;

/** What the step and loop reads are for: the rows finished at `since` or later and those of the runs listed. */
interface RowScope {
  /** Rows at this time or later (every row for a null `since`). */
  since: string | null;
  runIds: number[];
  /** Only the rows of the runs listed: `since` is not read, and no run listed gives no row. */
  onlyRuns?: boolean;
}

/** The loop rows recorded at `since` or later and those of the runs with these ids (every loop row for a null `since`). */
export function loopRows(
  manager: EntityManager,
  { since, runIds, onlyRuns = false }: RowScope,
): Promise<StatsLoopRow[]> {
  if (onlyRuns ? runIds.length === 0 : since === null && runIds.length === 0) {
    return Promise.resolve([]);
  }
  const wanted = onlyRuns
    ? [`run_id IN (${placeholders(runIds)})`]
    : [
        ...(since === null ? ['1'] : ['created_at >= ?']),
        ...(since === null || runIds.length === 0 ? [] : [`run_id IN (${placeholders(runIds)})`]),
      ];
  const params = onlyRuns ? runIds : since === null ? [] : [since, ...runIds];
  return manager.query(
    `SELECT run_id AS runId, counter, reason, detail, created_at AS createdAt FROM loop_events
       WHERE ${wanted.join(' OR ')} ORDER BY id`,
    params,
  );
}

/**
 * The step rows that finished at `since` or later and those of the runs with these ids (every step row for a null
 * `since`), in one statement, as plain rows: no entity is built for each of thousands. A visit's cost and tokens are the sums of the log rows linked to it, and its
 * code-review report time the sum of the exchanges that are no helper's. The run's pings follow the visits, one row
 * each. Every row carries the runtime it ran on: its own, else its run's. The visits also come as the rows the working time is summed from.
 */
export async function stepRows(
  manager: EntityManager,
  { since, runIds, onlyRuns = false }: RowScope,
): Promise<{ steps: StatsStepRow[]; durationRows: DurationRows }> {
  if (onlyRuns && runIds.length === 0) {
    return { steps: [], durationRows: { stats: [], reportMs: new Map() } };
  }
  const listed = placeholders(runIds);
  const pingFinished = `CASE WHEN call.finished_at = '' THEN call.started_at ELSE call.finished_at END`;
  const wantedSteps = onlyRuns
    ? `SELECT id FROM step_stats WHERE run_id IN (${listed})`
    : `SELECT id FROM step_stats WHERE run_id IN (${listed}) OR finished_at >= ?`;
  const scoped = onlyRuns || since !== null;
  const logScope = scoped ? ` AND step_stat_id IN (${wantedSteps})` : '';
  const visitScope = scoped ? ` WHERE step.id IN (${wantedSteps})` : '';
  const pingScope = !scoped
    ? ''
    : onlyRuns
      ? ` AND run.id IN (${listed})`
      : ` AND (run.id IN (${listed}) OR ${pingFinished} >= ?)`;
  let params: (string | number)[] = [];
  if (onlyRuns) {
    params = [...runIds, ...runIds, ...runIds];
  } else if (since !== null) {
    params = [...runIds, since, ...runIds, since, ...runIds, since];
  }
  const rows: (Omit<StatsStepRow, 'ping'> & StepRowExtras)[] = await manager.query(
    `SELECT 0 AS ping, step.id AS statId, 0 AS callId, step.run_id AS runId, step.step AS step, COALESCE(NULLIF(step.runtime, ''), run.runtime) AS runtime,
         step.model AS model, step.effort AS effort, step.status AS status, step.kill_reason AS killReason,
         COALESCE(log.usd, 0) AS usd, COALESCE(log.tokensIn, 0) AS tokensIn, COALESCE(log.tokensOut, 0) AS tokensOut,
         step.duration_ms AS durationMs, step.finished_at AS finishedAt, step.shell_edits AS shellEdits,
         step.step_started_at AS stepStartedAt, step.started_at AS startedAt, log.reportMs AS reportMs
       FROM step_stats step
       JOIN runs run ON run.id = step.run_id
       LEFT JOIN (
         SELECT step_stat_id, SUM(own_usd) AS usd,
           SUM(input_tokens + cache_read_tokens + cache_write_tokens) AS tokensIn, SUM(output_tokens) AS tokensOut,
           SUM(CASE WHEN kind <> 'helper' THEN duration_ms END) AS reportMs
         FROM agent_exchanges WHERE step_stat_id > 0${logScope} GROUP BY step_stat_id
       ) log ON log.step_stat_id = step.id${visitScope}
       UNION ALL
       SELECT 1, 0, call.id, run.id, COALESCE(call.step, ''), COALESCE(NULLIF(call.runtime, ''), run.runtime), call.model, call.effort, 'done', NULL,
         call.own_usd, call.input_tokens + call.cache_read_tokens + call.cache_write_tokens, call.output_tokens,
         0, ${pingFinished}, 0, NULL, NULL, NULL
       FROM agent_exchanges call JOIN runs run ON run.key = call.run_key
       WHERE call.kind = 'ping'${pingScope}
       ORDER BY ping, statId, callId`,
    params,
  );
  const steps: StatsStepRow[] = [];
  const stats: DurationRows['stats'] = [];
  const reportMs = new Map<number, number>();
  for (const row of rows) {
    // Plain assignments: this loop runs once for every step row of the range.
    const step: StatsStepRow = {
      runId: row.runId,
      step: row.step,
      runtime: row.runtime,
      model: row.model,
      effort: row.effort,
      status: row.status,
      killReason: row.killReason,
      usd: row.usd,
      tokensIn: row.tokensIn,
      tokensOut: row.tokensOut,
      durationMs: row.durationMs,
      finishedAt: row.finishedAt,
      shellEdits: row.shellEdits,
    };
    if (row.ping) {
      steps.push({ ...step, ping: true });
      continue;
    }
    steps.push(step);
    stats.push({
      id: row.statId,
      runId: row.runId,
      step: row.step,
      durationMs: row.durationMs,
      stepStartedAt: row.stepStartedAt,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
    });
    if (row.reportMs !== null) {
      reportMs.set(row.statId, Number(row.reportMs) || 0);
    }
  }
  return { steps, durationRows: { stats, reportMs } };
}
