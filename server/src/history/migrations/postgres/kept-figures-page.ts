import type { EntityManager } from 'typeorm';
import { rows } from '../../database/raw-query';
import { isJson, jsonText } from '../../database/sql-dialect';
import { mergedRunSql, plannedColumn, skippedRunSql } from '../../run-state';
import { isReturn } from '../../visits/loop-detail';
import { finishedSql } from '../../stats/finished';

/** A run with what the fill needs of it and of its family. */
export interface PageRun {
  id: number;
  key: string;
  parentRunId: number | null;
  status: string;
  spentUsd: number;
  tokens: number;
  returns: number;
  /** The backlog and the milestone of its top-level run. */
  backlogId: number | null;
  milestoneId: number | null;
  /** 1 when its top-level run is a backlog task that has not started. */
  planned: number;
  doneAt: string | null;
  endedAt: string | null;
  updatedAt: string;
  merged: number;
  closed: number;
  skipped: number;
  /** Its subtasks, and those of them that were not skipped. */
  children: number;
  tasks: number;
  /** Its own spend and returns with its subtasks'. */
  familyUsd: number;
  familyReturns: number;
}

export interface PageStep {
  id: number;
  runId: number;
  step: string;
  /** The runtime the step ran on: its own, else its run's. */
  runtime: string;
  model: string;
  effort: string;
  status: string;
  killReason: string | null;
  usd: number;
  tokensIn: number;
  tokensOut: number;
  durationMs: number;
  stepStartedAt: string | null;
  startedAt: string;
  finishedAt: string;
  reportMs: number;
}

/** A keep-warm ping of a run: its cost counts, it is no visit and has no agent time. */
export interface PagePing {
  runId: number;
  step: string;
  runtime: string;
  model: string;
  effort: string;
  usd: number;
  tokensIn: number;
  tokensOut: number;
  at: string;
}

export interface PageLoop {
  runId: number;
  counter: string;
  reason: string;
  detail: string | null;
  createdAt: string;
}

export interface Page {
  runs: PageRun[];
  steps: PageStep[];
  pings: PagePing[];
  /** Only the loop rows that are returns. */
  returns: PageLoop[];
}

/** The runs with these ids, their step rows, ping rows and return rows, each in one statement. */
export async function readPage(manager: EntityManager, ids: number[]): Promise<Page> {
  const closed = `CASE WHEN ${isJson('r.merge_outcome')} THEN CASE WHEN ${jsonText('r.merge_outcome', 'closed')} IS NOT NULL THEN 1 ELSE 0 END ELSE 0 END`;
  const children = (condition = 'TRUE') => `FROM runs child WHERE child.parent_run_id = r.id AND ${condition}`;
  const runs = await rows<PageRun>(
    manager,
    `SELECT r.id AS id, r.key AS key, r.parent_run_id AS "parentRunId", r.status AS status, r.spent_usd AS "spentUsd",
       r.tokens AS tokens, r.returns AS returns, top.backlog_id AS "backlogId", top.milestone_id AS "milestoneId",
       ${plannedColumn('top')},
       r.done_at AS "doneAt", r.ended_at AS "endedAt", r.updated_at AS "updatedAt",
       CASE WHEN ${mergedRunSql('r')} THEN 1 ELSE 0 END AS merged,
       CASE WHEN r.state = 'done' AND ${closed} = 1 AND NOT ${mergedRunSql('r')} THEN 1 ELSE 0 END AS closed,
       CASE WHEN ${skippedRunSql('r')} THEN 1 ELSE 0 END AS skipped,
       (SELECT COUNT(*) ${children()}) AS children,
       (SELECT COUNT(*) ${children(`NOT ${skippedRunSql('child')}`)}) AS tasks,
       r.spent_usd + (SELECT COALESCE(SUM(child.spent_usd), 0) ${children()}) AS "familyUsd",
       r.returns + (SELECT COALESCE(SUM(child.returns), 0) ${children()}) AS "familyReturns"
     FROM runs r JOIN runs top ON top.id = COALESCE(r.parent_run_id, r.id)
     WHERE r.id IN (:...ids) ORDER BY r.id`,
    { ids },
  );
  const steps = await rows<PageStep>(
    manager,
    `SELECT step.id AS id, step.run_id AS "runId", step.step AS step, COALESCE(NULLIF(step.runtime, ''), run.runtime) AS runtime,
       COALESCE(step.model, '') AS model, COALESCE(step.effort, '') AS effort, step.status AS status,
       step.kill_reason AS "killReason", step.usd AS usd, step.tokens_in AS "tokensIn", step.tokens_out AS "tokensOut",
       step.duration_ms AS "durationMs", step.step_started_at AS "stepStartedAt", step.started_at AS "startedAt",
       step.finished_at AS "finishedAt", step.report_ms AS "reportMs"
     FROM step_stats step JOIN runs run ON run.id = step.run_id
     WHERE step.run_id IN (:...ids) AND ${finishedSql('step')} ORDER BY step.id`,
    { ids },
  );
  const pings = await rows<PagePing>(
    manager,
    `SELECT run.id AS "runId", COALESCE(call.step, '') AS step, COALESCE(NULLIF(call.runtime, ''), run.runtime) AS runtime,
       COALESCE(call.model, '') AS model, COALESCE(call.effort, '') AS effort, call.own_usd AS usd,
       call.input_tokens + call.cache_read_tokens + call.cache_write_tokens AS "tokensIn", call.output_tokens AS "tokensOut",
       CASE WHEN call.finished_at = '' THEN call.started_at ELSE call.finished_at END AS at
     FROM agent_exchanges call JOIN runs run ON run.key = call.run_key
     WHERE call.kind = 'ping' AND run.id IN (:...ids) ORDER BY call.id`,
    { ids },
  );
  const loops = await rows<PageLoop>(
    manager,
    `SELECT run_id AS "runId", counter, reason, detail, created_at AS "createdAt" FROM loop_events
     WHERE run_id IN (:...ids) ORDER BY id`,
    { ids },
  );
  return { runs, steps, pings, returns: loops.filter(isReturn) };
}
