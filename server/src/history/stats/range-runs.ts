import type { RunEntity } from '../entities';

export type StatsRunRow = Pick<RunEntity, 'id' | 'key' | 'prompt' | 'status' | 'runtime' | 'createdAt'> &
  Partial<
    Pick<
      RunEntity,
      'title' | 'parentRunId' | 'state' | 'mergeOutcome' | 'doneAt' | 'startedBy' | 'spentUsd' | 'activeMs'
    >
  > & {
    /** 1 for a planned run: a backlog task that has not started. */
    planned?: number;
    /** The milestone the run holds a task of, or null for a run with none. */
    milestoneId: number | null;
  };

/** A top-level run done in the range, with what a merge counts at its done time. A planned run is never one. */
export type StatsDoneRow = Pick<StatsRunRow, 'id'> & Pick<StatsRunRow, 'state' | 'mergeOutcome' | 'doneAt'>;

/** A row of the runs statement: the first run's time and a run; the run is null when the range holds none. */
export type FoundRun = { firstRunAt: string | null } & Omit<StatsRunRow, 'id'> & { id: number | null };

/**
 * Splits the rows of the runs statement. The runs of the range are those created at `since` or later and those done
 * since; the top-level runs done since that were created before it are only listed in `doneRuns`.
 */
export function rangeRunsOf(
  found: FoundRun[],
  since: string | null,
): { firstRunAt: string | null; runs: StatsRunRow[]; doneRuns: StatsDoneRow[] } {
  const rows = found.flatMap(({ firstRunAt: _firstRunAt, id, ...run }) => (id === null ? [] : [{ ...run, id }]));
  const topDone = (run: { parentRunId?: number | null; doneAt?: string | null }): boolean =>
    (run.parentRunId ?? null) === null &&
    (run.doneAt ?? null) !== null &&
    (since === null || (run.doneAt as string) >= since);
  return {
    firstRunAt: found[0]?.firstRunAt ?? null,
    runs: rows.filter((run) => since === null || run.createdAt >= since),
    doneRuns: rows
      .filter((run) => topDone(run) && !run.planned)
      .map(({ id, state, mergeOutcome, doneAt }) => ({ id, state, mergeOutcome, doneAt })),
  };
}
