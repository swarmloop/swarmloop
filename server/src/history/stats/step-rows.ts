import type { EntityManager } from 'typeorm';
import type { LoopEventEntity, StepStatEntity } from '../entities';
import type { DurationRows } from '../runs/reads/run-durations';
import { rows } from '../database/raw-query';

/** What a step read carries besides the step row: what tells a visit from a ping, and the times durations need. */
interface StepRowExtras {
  ping: 0 | 1;
  statId: number;
  callId: number;
  stepStartedAt: string | null;
  startedAt: string;
  reportMs: number;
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
    ? ['run_id IN (:...runIds)']
    : [
        ...(since === null ? ['TRUE'] : ['created_at >= :since']),
        ...(since === null || runIds.length === 0 ? [] : ['run_id IN (:...runIds)']),
      ];
  return rows<StatsLoopRow>(
    manager,
    `SELECT run_id AS "runId", counter, reason, detail, created_at AS "createdAt" FROM loop_events
       WHERE ${wanted.join(' OR ')} ORDER BY id`,
    { since, runIds },
  );
}

/**
 * The step rows that finished at `since` or later and those of the runs with these ids (every step row for a null
 * `since`), in one statement, as plain rows: no entity is built for each of thousands. A visit's cost, tokens and
 * code-review report time are the ones its step row keeps; no call row is joined to it. The run's pings, which no
 * visit holds, follow the visits, one row each, listed by their own time. Every row carries the runtime it ran on: its own, else its run's. The visits also come as the rows the working time is summed from.
 */
export async function stepRows(
  manager: EntityManager,
  { since, runIds, onlyRuns = false }: RowScope,
): Promise<{ steps: StatsStepRow[]; durationRows: DurationRows }> {
  if (onlyRuns && runIds.length === 0) {
    return { steps: [], durationRows: { stats: [], reportMs: new Map() } };
  }
  const pingFinished = `CASE WHEN call.finished_at = '' THEN call.started_at ELSE call.finished_at END`;
  const listed = runIds.length === 0 ? [] : ['run_id IN (:...runIds)'];
  const wantedSteps = `SELECT id FROM step_stats WHERE ${(onlyRuns ? listed : [...listed, 'finished_at >= :since']).join(' OR ')}`;
  const scoped = onlyRuns || since !== null;
  const visitScope = scoped ? ` WHERE step.id IN (${wantedSteps})` : '';
  const pingScope = !scoped
    ? ''
    : onlyRuns
      ? ' AND run.id IN (:...runIds)'
      : ` AND (${[...(runIds.length === 0 ? [] : ['run.id IN (:...runIds)']), `${pingFinished} >= :since`].join(' OR ')})`;
  const found = await rows<Omit<StatsStepRow, 'ping'> & StepRowExtras>(
    manager,
    `SELECT 0 AS ping, step.id AS "statId", 0 AS "callId", step.run_id AS "runId", step.step AS step, COALESCE(NULLIF(step.runtime, ''), run.runtime) AS runtime,
         step.model AS model, step.effort AS effort, step.status AS status, step.kill_reason AS "killReason",
         step.usd AS usd, step.tokens_in AS "tokensIn", step.tokens_out AS "tokensOut",
         step.duration_ms AS "durationMs", step.finished_at AS "finishedAt", step.shell_edits AS "shellEdits",
         step.step_started_at AS "stepStartedAt", step.started_at AS "startedAt", step.report_ms AS "reportMs"
       FROM step_stats step
       JOIN runs run ON run.id = step.run_id${visitScope}
       UNION ALL
       SELECT 1, 0, call.id, run.id, COALESCE(call.step, ''), COALESCE(NULLIF(call.runtime, ''), run.runtime), call.model, call.effort, 'done', NULL,
         call.own_usd, call.input_tokens + call.cache_read_tokens + call.cache_write_tokens, call.output_tokens,
         0, ${pingFinished}, 0, NULL, NULL, NULL
       FROM agent_exchanges call JOIN runs run ON run.key = call.run_key
       WHERE call.kind = 'ping'${pingScope}
       ORDER BY ping, "statId", "callId"`,
    { since, runIds },
  );
  const steps: StatsStepRow[] = [];
  const stats: DurationRows['stats'] = [];
  const reportMs = new Map<number, number>();
  for (const row of found) {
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
    reportMs.set(row.statId, Number(row.reportMs) || 0);
  }
  return { steps, durationRows: { stats, reportMs } };
}
