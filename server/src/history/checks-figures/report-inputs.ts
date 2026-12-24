import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { settled } from '../../contract/steps/subtask';
import { statusOf } from '../backlog/task-rows';
import { rows } from '../database/raw-query';
import { doneRunSql, mergedRunSql, taskStateColumn, type TaskStateRow } from '../run-state';
import { readLoopDetail } from '../visits/loop-detail';

/** A finished run of a repository, with the checks and CI time its visits kept. */
export interface FinishedReportRun {
  id: number;
  key: string;
  doneAt: string;
  checksMs: number;
  ciMs: number;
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

/** The SQL condition on `runs` that holds for a finished run of the repository: done, with check or CI rows of it. */
function finishedRunSql(repositoryExpr: string): string {
  return `${doneRunSql('runs')} AND done_at IS NOT NULL
         AND (EXISTS (SELECT 1 FROM check_commands c WHERE c.run_id = runs.id AND c.repo = ${repositoryExpr})
           OR EXISTS (SELECT 1 FROM ci_jobs j WHERE j.run_id = runs.id AND j.repository = ${repositoryExpr}))`;
}

/** The one reader of the stored rows a repository's checks report is computed from. Each read takes only the columns it uses. */
@Injectable()
export class ChecksReportInputs {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * The done runs that have check or CI rows of the repository, newest first. A repository the backlog's runs only read
   * has none. With `after`, only the runs done after that time.
   */
  finishedRuns(repository: string, limit: number, after?: string): Promise<FinishedReportRun[]> {
    return rows<FinishedReportRun>(
      this.dataSource,
      `SELECT id, key, done_at AS "doneAt", checks_ms AS "checksMs", ci_ms AS "ciMs" FROM runs
       WHERE ${finishedRunSql(':repository')}
         ${after === undefined ? '' : 'AND done_at > :after'}
       ORDER BY done_at DESC, id DESC
       LIMIT :limit`,
      { repository, limit, after },
    );
  }

  /**
   * Of these pairs of a backlog and a repository, the ones the checks report pass has not looked at since a run finished:
   * the newest finished run of the repository differs from the key the pair's baseline took in, or the pair has no
   * baseline. A repository with no finished run is never returned. One query for every pair.
   */
  async newlyFinished(
    pairs: { backlogId: number; repository: string }[],
  ): Promise<{ backlogId: number; repository: string; runKey: string }[]> {
    if (pairs.length === 0) return [];
    return rows<{ backlogId: number; repository: string; runKey: string }>(
      this.dataSource,
      `SELECT p.backlog_id AS "backlogId", p.repository, newest.key AS "runKey"
       FROM unnest(ARRAY[:...backlogIds]::integer[], ARRAY[:...repositories]::text[]) AS p(backlog_id, repository)
       CROSS JOIN LATERAL (
         SELECT key FROM runs WHERE ${finishedRunSql('p.repository')} ORDER BY done_at DESC, id DESC LIMIT 1
       ) newest
       LEFT JOIN checks_baselines b ON b.backlog_id = p.backlog_id AND b.repository = p.repository
       WHERE b.id IS NULL OR b.last_run_key IS DISTINCT FROM newest.key`,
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

  /** The task of the newest done run of the backlog that tunes the repository's checks and was done after `from` and up to `to`. */
  async tuningMergedBetween(backlogId: number, repository: string, from: string, to: string): Promise<string | null> {
    const [run] = await rows<{ taskId: string }>(
      this.dataSource,
      `SELECT task_id AS "taskId" FROM runs
       WHERE backlog_id = :backlogId AND tunes_checks = :repository AND ${mergedRunSql('runs')}
         AND done_at > :from AND done_at <= :to
       ORDER BY done_at DESC, id DESC
       LIMIT 1`,
      { backlogId, repository, from, to },
    );
    return run?.taskId ?? null;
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
       WHERE s.run_id IN (:...ids) AND s.step = 'checks' AND r.source IS NOT NULL`,
      { ids },
    );
  }

  private visitRows(ids: number[]): Promise<VisitRow[]> {
    return rows<VisitRow>(
      this.dataSource,
      `SELECT run_id AS "runId", step, duration_ms AS "durationMs" FROM step_stats
       WHERE run_id IN (:...ids) AND step IN ('implement', 'checks', 'pipeline')`,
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
