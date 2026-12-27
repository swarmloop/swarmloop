import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { rows } from '../database/raw-query';
import { doneRunSql, mergedRunSql } from '../run-state';
import { backlogRunSql } from './report-inputs';

/** How many merged tunings the read lists; the others are only counted. */
const TUNING_LIMIT = 10;
/** How far from a merge the runs that tell what it changed finished. */
const WINDOW_MS = 24 * 60 * 60 * 1000;

/** A finished run of the backlog with the minutes its visits kept. */
export interface PeriodRun {
  id: number;
  doneAt: string;
  checksMs: number;
  ciMs: number;
}

/** The finished run a window holds: when it finished and its minutes. */
export type WindowRun = Omit<PeriodRun, 'id'>;

/** One check command of a run of the period. */
export interface PeriodCheck {
  runId: number;
  name: string | null;
  command: string;
  status: string;
  queuedAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
}

/** One CI job of a run of the period. */
export interface PeriodJob {
  runId: number;
  name: string;
  durationMs: number;
}

/** A merged task that tunes checks. */
export interface TuningMerge {
  key: string;
  title: string | null;
  doneAt: string;
}

/** Every stored row the Checks and CI page of a backlog is worked out from. */
export interface ChecksPeriodRows {
  runs: PeriodRun[];
  checks: PeriodCheck[];
  jobs: PeriodJob[];
  /** The newest merged tunings, newest first. */
  tunings: TuningMerge[];
  /** The merged tunings the list leaves out. */
  olderTunings: number;
  /** The finished runs within 24 hours of any listed tuning's merge. */
  windowRuns: WindowRun[];
}

const EMPTY: ChecksPeriodRows = { runs: [], checks: [], jobs: [], tunings: [], olderTunings: 0, windowRuns: [] };

/** The one reader of the kept rows of the Checks and CI page: six statements at most, whatever the history holds. */
@Injectable()
export class ChecksPeriodReads {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * The rows of the backlog's finished runs since `since`, with their check commands and CI jobs, and of its newest
   * merged tunings with the runs finished within 24 hours of each. An unknown backlog gives no rows.
   */
  async read(backlog: string, since: string): Promise<ChecksPeriodRows> {
    const [found] = await rows<{ id: number }>(
      this.dataSource,
      'SELECT id FROM backlogs WHERE name = :name AND NOT deleting',
      {
        name: backlog,
      },
    );
    if (!found) return EMPTY;
    const runs = await this.doneRuns(found.id, since);
    const ids = runs.map((run) => run.id);
    const [checks, jobs, tuned] = await Promise.all([
      ids.length > 0 ? this.checkRows(ids) : [],
      ids.length > 0 ? this.jobRows(ids) : [],
      this.tuningRows(found.id),
    ]);
    const windowRuns = tuned.tunings.length > 0 ? await this.windowRuns(found.id, tuned.tunings) : [];
    return { runs, checks, jobs, ...tuned, windowRuns };
  }

  private doneRuns(backlogId: number, since: string): Promise<PeriodRun[]> {
    return rows<PeriodRun>(
      this.dataSource,
      `SELECT id, done_at AS "doneAt", checks_ms AS "checksMs", ci_ms AS "ciMs" FROM runs
       WHERE ${doneRunSql('runs')} AND done_at >= :since AND ${backlogRunSql(':backlogId')}`,
      { backlogId, since },
    );
  }

  private checkRows(ids: number[]): Promise<PeriodCheck[]> {
    return rows<PeriodCheck>(
      this.dataSource,
      `SELECT run_id AS "runId", name, command, status, queued_at AS "queuedAt", started_at AS "startedAt",
              ended_at AS "endedAt"
       FROM check_commands WHERE run_id = ANY(ARRAY[:...ids]::integer[])`,
      { ids },
    );
  }

  private jobRows(ids: number[]): Promise<PeriodJob[]> {
    return rows<PeriodJob>(
      this.dataSource,
      `SELECT run_id AS "runId", name, duration_ms AS "durationMs"
       FROM ci_jobs WHERE run_id = ANY(ARRAY[:...ids]::integer[])`,
      { ids },
    );
  }

  private async tuningRows(backlogId: number): Promise<Pick<ChecksPeriodRows, 'tunings' | 'olderTunings'>> {
    const found = await rows<TuningMerge & { total: string }>(
      this.dataSource,
      `SELECT key, title, done_at AS "doneAt", COUNT(*) OVER () AS total FROM runs
       WHERE backlog_id = :backlogId AND tunes_checks IS NOT NULL AND ${mergedRunSql('runs')}
         AND task_status = 'merged' AND parent_run_id IS NULL AND done_at IS NOT NULL
       ORDER BY done_at DESC, id DESC
       LIMIT :limit`,
      { backlogId, limit: TUNING_LIMIT },
    );
    const tunings = found.map(({ key, title, doneAt }) => ({ key, title, doneAt }));
    return { tunings, olderTunings: found.length > 0 ? Number(found[0].total) - found.length : 0 };
  }

  /**
   * The finished runs whose done time is within 24 hours before or after a merge, in one statement. The windows go as two
   * lists, and each is one range seek of IDX_runs_done_at, so the rows read are those of the windows and never those
   * between them; `id IN` counts a run that two windows hold once.
   */
  private windowRuns(backlogId: number, tunings: TuningMerge[]): Promise<WindowRun[]> {
    const merged = tunings.map(({ doneAt }) => Date.parse(doneAt));
    const froms = merged.map((at) => new Date(at - WINDOW_MS).toISOString());
    const tos = merged.map((at) => new Date(at + WINDOW_MS).toISOString());
    return rows<WindowRun>(
      this.dataSource,
      `SELECT done_at AS "doneAt", checks_ms AS "checksMs", ci_ms AS "ciMs" FROM runs
       WHERE runs.id IN (
         SELECT windowed.id
         FROM unnest(ARRAY[:...froms]::text[], ARRAY[:...tos]::text[]) AS w(from_at, to_at)
         CROSS JOIN LATERAL (
           SELECT runs.id FROM runs
           WHERE runs.done_at >= w.from_at AND runs.done_at <= w.to_at
             AND ${doneRunSql('runs')} AND ${backlogRunSql(':backlogId')}
         ) windowed)`,
      { backlogId, froms, tos },
    );
  }
}
