import type { EntityManager } from 'typeorm';
import { rows as rawRows } from '../../database/raw-query';
import { finishedSql } from '../../stats/finished';
import { activeDurationMs, toDurationParts } from './active-duration';
import type { StepStatEntity } from '../../entities';

/** The step rows the durations are summed from, in id order, and the code-review report time of each visit. */
interface DurationRows {
  stats: Pick<StepStatEntity, 'id' | 'runId' | 'step' | 'durationMs' | 'stepStartedAt' | 'startedAt' | 'finishedAt'>[];
  reportMs: ReadonlyMap<number, number>;
}

/** The active time of each run in `rows`. */
function durationsOf({ stats, reportMs }: DurationRows): Map<number, number> {
  const byRun = new Map<number, DurationRows['stats']>();
  for (const stat of stats) {
    const rows = byRun.get(stat.runId) ?? [];
    rows.push(stat);
    byRun.set(stat.runId, rows);
  }
  const totals = new Map<number, number>();
  for (const [runId, rows] of byRun) {
    totals.set(runId, activeDurationMs(toDurationParts(rows, reportMs)));
  }
  return totals;
}

/**
 * The active time of every run, or only of the runs with these ids, counted from their step rows by raw SQL through
 * `manager`; the report time is read from each step row. The visit writer does not call it: it adds each visit's part.
 * Its one user is the start recount of runs from older builds (run-recount.ts).
 */
export async function activeMsOfRuns(manager: EntityManager, runIds?: number[]): Promise<Map<number, number>> {
  const scope = runIds ? 'AND run_id IN (:...runIds)' : '';
  const rows = await rawRows<DurationRows['stats'][number] & { report_ms: number }>(
    manager,
    `SELECT id, run_id AS "runId", step, duration_ms AS "durationMs", step_started_at AS "stepStartedAt",
            started_at AS "startedAt", finished_at AS "finishedAt", report_ms
     FROM step_stats WHERE ${finishedSql('step_stats')} ${scope} ORDER BY id ASC`,
    { runIds },
  );
  const reportMs = new Map(rows.map((row) => [row.id, row.report_ms]));
  return durationsOf({ stats: rows, reportMs });
}
