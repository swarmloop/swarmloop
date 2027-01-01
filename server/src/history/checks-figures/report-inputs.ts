import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { settled } from '../../contract/steps/subtask';
import { statusOf } from '../backlog/task-rows';
import { rows } from '../database/raw-query';
import { doneRunSql, mergedRunSql, taskStateColumn, type TaskStateRow } from '../run-state';
import { readLoopDetail } from '../visits/loop-detail';
import { finishedSql } from '../stats/finished';

/** A finished run of a repository, with the checks and CI time its visits kept. */
export interface FinishedReportRun {
  id: number;
  key: string;
  doneAt: string;
  checksMs: number;
  ciMs: number;
}

/** A finished run on the list the checks report pass has not looked at, with a pair it is a finished run of, if any. */
export interface PendingRun {
  runId: number;
  runKey: string;
  doneAt: string;
  backlogId: number | null;
  repository: string | null;
}

/** One finished check command of a checks visit. */
export interface CheckRow {
  runId: number;
  attemptId: string;
  command: string;
  name: string | null;
  commandIndex: number;
  queuedAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  cores: number | null;
  browserCores: number | null;
}

/** One CPU sample of a checks visit, by the attempt of the visit and its source. */
export interface SampleRow {
  attemptId: string;
  source: string;
  cpuPercent: number;
}

/** The time of one visit of the implement, checks or pipeline step. */
export interface VisitRow {
  runId: number;
  step: string;
  durationMs: number;
}

/** One return of the checks or pipeline step, with the commands or jobs that failed. */
export interface LoopRow {
  runId: number;
  counter: string;
  commands: string[];
  jobs: string[];
}

/** One pass after a failure on the same code. `runKey` is the key of the run that recorded it. */
export interface FlakyRow {
  runKey: string;
  project: string;
  test: string;
}

/** One pass after a failure recorded for a repository: its id, the run that recorded it, the test or job and the time. */
export interface FlakyRecorded {
  id: number;
  runKey: string;
  test: string;
  createdAt: string;
}

/** The newest merged task that tunes a repository's checks: its slug, when its run started and when it was done. */
interface TuningMerge {
  taskId: string;
  startedAt: string;
  doneAt: string;
}

export interface CiStepRow {
  name: string;
  ms: number;
  setUp: boolean;
  result: string;
}

/** One job of a run's finished CI. */
export interface CiJobRow {
  runId: number;
  project: string;
  jobId: number;
  name: string;
  result: string;
  durationMs: number;
  queuedMs: number | null;
  startedAt: string | null;
  endedAt: string | null;
  steps: CiStepRow[] | null;
}

/** Every stored row the checks report of a repository reads over some runs. */
export interface ChecksReportRows {
  checks: CheckRow[];
  samples: SampleRow[];
  visits: VisitRow[];
  loops: LoopRow[];
  flaky: FlakyRow[];
  jobs: CiJobRow[];
}

const NO_ROWS: ChecksReportRows = { checks: [], samples: [], visits: [], loops: [], flaky: [], jobs: [] };

function readSteps(text: string | null): CiStepRow[] | null {
  return text === null ? null : (JSON.parse(text) as CiStepRow[]);
}

/** The SQL condition on `runs` for a run of the backlog: the run of one of its tasks, or a part of such a run. */
export function backlogRunSql(backlogExpr: string): string {
  return `(runs.backlog_id = ${backlogExpr}
           OR runs.parent_run_id IN (SELECT task.id FROM runs task WHERE task.backlog_id = ${backlogExpr}))`;
}

/**
 * The finished runs of a pair one look reads, whatever the history holds: the runs among them that publish the repository
 * are the ones a look counts from, and a report covers only what its trigger takes.
 */
const FINISHED_WINDOW = 100;

/**
 * The SQL condition on `runs` that holds for a finished run of the repository for the backlog: done, one of the
 * backlog's own runs, with check or CI rows of it. Whether the run publishes the repository is the delivery list's to
 * say, and the caller reads it with the one rule for it.
 */
function finishedRunSql(backlogExpr: string, repositoryExpr: string): string {
  return `${doneRunSql('runs')} AND done_at IS NOT NULL AND ${backlogRunSql(backlogExpr)}
         AND (EXISTS (SELECT 1 FROM check_commands c WHERE c.run_id = runs.id AND c.repo = ${repositoryExpr})
           OR EXISTS (SELECT 1 FROM ci_jobs j WHERE j.run_id = runs.id AND j.repository = ${repositoryExpr}))`;
}

/** The one reader of the stored rows a repository's checks report is computed from. Each read takes only the columns it uses. */
@Injectable()
export class ChecksReportInputs {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * The newest FINISHED_WINDOW done runs of the backlog that have check or CI rows of the repository, newest first, in one
   * query, however many older ones there are. Which of them publish the repository is the delivery list's to say, and the
   * caller keeps those.
   */
  finishedRuns(backlogId: number, repository: string): Promise<FinishedReportRun[]> {
    return rows<FinishedReportRun>(
      this.dataSource,
      `SELECT id, key, done_at AS "doneAt", checks_ms AS "checksMs", ci_ms AS "ciMs" FROM runs
       WHERE ${finishedRunSql(':backlogId', ':repository')}
       ORDER BY done_at DESC, id DESC
       LIMIT :limit`,
      { backlogId, repository, limit: FINISHED_WINDOW },
    );
  }

  /**
   * The runs on the list of finished runs the checks report pass has not looked at, each with the pairs of a backlog and
   * a repository it is a finished run of (a run of no pair comes once, with no backlog and no repository). One query for
   * every pair, which reads only the list, so a pass with nothing new reads no old run.
   */
  async newlyFinished(pairs: { backlogId: number; repository: string }[]): Promise<PendingRun[]> {
    const listed = pairs.length > 0;
    return rows<PendingRun>(
      this.dataSource,
      `SELECT pending.run_id AS "runId", runs.key AS "runKey", runs.done_at AS "doneAt",
              p.backlog_id AS "backlogId", p.repository AS repository
       FROM checks_pending_runs pending
       JOIN runs ON runs.id = pending.run_id
       LEFT JOIN unnest(${listed ? 'ARRAY[:...backlogIds]' : 'ARRAY[]'}::integer[], ${listed ? 'ARRAY[:...repositories]' : 'ARRAY[]'}::text[])
         AS p(backlog_id, repository)
         ON ${doneRunSql('runs')} AND runs.done_at IS NOT NULL AND ${backlogRunSql('p.backlog_id')}
            AND (EXISTS (SELECT 1 FROM check_commands c WHERE c.run_id = runs.id AND c.repo = p.repository)
              OR EXISTS (SELECT 1 FROM ci_jobs j WHERE j.run_id = runs.id AND j.repository = p.repository))
       ORDER BY pending.run_id`,
      { backlogIds: pairs.map((pair) => pair.backlogId), repositories: pairs.map((pair) => pair.repository) },
    );
  }

  /** Whether the backlog holds a task that tunes the repository's checks and is not settled, as a backlog task's status says. */
  async tuningOpen(backlogId: number, repository: string): Promise<boolean> {
    const found = await rows<{ taskState: string }>(
      this.dataSource,
      `SELECT ${taskStateColumn('runs')} AS "taskState" FROM runs WHERE backlog_id = :backlogId AND tunes_checks = :repository`,
      { backlogId, repository },
    );
    return found.some((row) => !settled({ status: statusOf(JSON.parse(row.taskState) as TaskStateRow) }));
  }

  /** The rows of the repository's checks and CI over these runs. */
  async rowsOf(runs: { id: number; key: string }[], repository: string): Promise<ChecksReportRows> {
    if (runs.length === 0) {
      return NO_ROWS;
    }
    const ids = runs.map((run) => run.id);
    const keys = runs.map((run) => run.key);
    const [checks, samples, visits, loops, flaky, jobs] = await Promise.all([
      this.checkRows(ids, repository),
      this.sampleRows(ids),
      this.visitRows(ids),
      this.loopRows(ids),
      this.flakyRows(keys),
      this.jobRows(ids, repository),
    ]);
    return { checks, samples, visits, loops, flaky, jobs };
  }

  /**
   * The task, the start and the end of the newest merged run of the backlog that tunes the repository's checks; null when
   * none merged.
   */
  async lastTuningMerge(backlogId: number, repository: string): Promise<TuningMerge | null> {
    const [run] = await rows<TuningMerge>(
      this.dataSource,
      `SELECT task_id AS "taskId", created_at AS "startedAt", done_at AS "doneAt" FROM runs
       WHERE backlog_id = :backlogId AND tunes_checks = :repository AND ${mergedRunSql('runs')}
       ORDER BY done_at DESC, id DESC
       LIMIT 1`,
      { backlogId, repository },
    );
    return run ?? null;
  }

  /**
   * Every pass after a failure recorded for the repository after `since` (every one when null), oldest first, whatever
   * run recorded it: one read by the repository's index, which does not depend on the runs of a report. An empty time
   * is before every record, so the statement is the same for both.
   */
  flakySince(repository: string, since: string | null): Promise<FlakyRecorded[]> {
    return rows<FlakyRecorded>(
      this.dataSource,
      `SELECT id, run_id AS "runKey", test, created_at AS "createdAt" FROM flaky_tests
       WHERE repository = :repository AND created_at > :since
       ORDER BY id`,
      { repository, since: since ?? '' },
    );
  }

  private checkRows(ids: number[], repository: string): Promise<CheckRow[]> {
    return rows<CheckRow>(
      this.dataSource,
      `SELECT run_id AS "runId", attempt_id AS "attemptId", command, name, command_index AS "commandIndex",
              queued_at AS "queuedAt", started_at AS "startedAt", ended_at AS "endedAt", cores,
              browser_cores AS "browserCores"
       FROM check_commands
       WHERE run_id IN (:...ids) AND repo = :repository AND status IN ('passed', 'failed')`,
      { ids, repository },
    );
  }

  private sampleRows(ids: number[]): Promise<SampleRow[]> {
    return rows<SampleRow>(
      this.dataSource,
      `SELECT s.attempt_id AS "attemptId", r.source, r.cpu_percent AS "cpuPercent"
       FROM resource_samples r JOIN step_stats s ON s.id = r.step_stat_id
       WHERE s.run_id IN (:...ids) AND s.step = 'checks' AND r.source IS NOT NULL AND ${finishedSql('s')}`,
      { ids },
    );
  }

  private visitRows(ids: number[]): Promise<VisitRow[]> {
    return rows<VisitRow>(
      this.dataSource,
      `SELECT run_id AS "runId", step, duration_ms AS "durationMs" FROM step_stats
       WHERE run_id IN (:...ids) AND step IN ('implement', 'checks', 'pipeline') AND ${finishedSql('step_stats')}`,
      { ids },
    );
  }

  private async loopRows(ids: number[]): Promise<LoopRow[]> {
    const found = await rows<{ runId: number; counter: string; detail: string | null }>(
      this.dataSource,
      `SELECT run_id AS "runId", counter, detail FROM loop_events
       WHERE run_id IN (:...ids) AND counter IN ('checks', 'pipeline')`,
      { ids },
    );
    return found.map(({ runId, counter, detail }) => {
      const read = readLoopDetail(detail);
      return { runId, counter, commands: read.commands ?? [], jobs: read.jobs ?? [] };
    });
  }

  private flakyRows(keys: string[]): Promise<FlakyRow[]> {
    return rows<FlakyRow>(
      this.dataSource,
      `SELECT run_id AS "runKey", project, test FROM flaky_tests WHERE run_id IN (:...keys)`,
      { keys },
    );
  }

  private async jobRows(ids: number[], repository: string): Promise<CiJobRow[]> {
    const found = await rows<Omit<CiJobRow, 'steps'> & { steps: string | null }>(
      this.dataSource,
      `SELECT run_id AS "runId", project, job_id AS "jobId", name, result, duration_ms AS "durationMs",
              queued_ms AS "queuedMs", started_at AS "startedAt", ended_at AS "endedAt", steps
       FROM ci_jobs WHERE run_id IN (:...ids) AND repository = :repository`,
      { ids, repository },
    );
    return found.map((job) => ({ ...job, steps: readSteps(job.steps) }));
  }
}
