import type { EntityManager, MigrationInterface, QueryRunner } from 'typeorm';
import { rows, write } from '../../database/raw-query';
import { PLANNER_STEP } from '../../../contract/steps/steps';
import { quarterOf } from '../../kept-figures/figure-writes';
import { finishedSql } from '../../stats/finished';

/** How many turns one page of the fill holds. It bounds memory only: the migration's transaction holds the writes. */
const PAGE = 200;

/** A turn that puts a visit in its quarter row: ended, and named a model or spent. A turn still running or waiting has put in none. */
interface VisitTurn {
  id: number;
  backlogId: number | null;
  milestoneId: number | null;
  runtime: string;
  model: string;
  effort: string;
  at: string;
}

/** The agents each run's visits ran on: the runtime of each step row and ping row, or the run's when the row has none. */
async function fillRunRuntimes(manager: EntityManager): Promise<void> {
  await write(
    manager,
    `UPDATE runs SET runtimes = COALESCE((
       SELECT jsonb_agg(used.runtime ORDER BY used.runtime) FROM (
         SELECT COALESCE(NULLIF(step.runtime, ''), runs.runtime) AS runtime FROM step_stats step
           WHERE step.run_id = runs.id AND ${finishedSql('step')}
         UNION
         SELECT COALESCE(NULLIF(call.runtime, ''), runs.runtime) FROM agent_exchanges call
           WHERE call.kind = 'ping' AND call.run_key = runs.key
       ) used
     ), '[]'::jsonb)`,
  );
}

/** The planner turns' visits by quarter row, as the turn writer adds them, read page by page. */
async function plannerVisits(manager: EntityManager): Promise<Map<string, { split: VisitTurn; visits: number }>> {
  const counted = new Map<string, { split: VisitTurn; visits: number }>();
  for (let after = 0; ;) {
    const turns = await rows<VisitTurn>(
      manager,
      `SELECT id, backlog_id AS "backlogId", milestone_id AS "milestoneId", COALESCE(runtime, '') AS runtime,
         COALESCE(model, '') AS model, COALESCE(effort, '') AS effort, COALESCE(finished_at, created_at) AS at
       FROM backlog_turns
       WHERE id > :after AND NOT (finished_at IS NULL AND status IN ('running', 'waiting'))
         AND (COALESCE(model, '') <> '' OR tokens_in + tokens_out > 0 OR usd > 0)
       ORDER BY id LIMIT :limit`,
      { after, limit: PAGE },
    );
    for (const turn of turns) {
      // A turn with no readable time has no quarter row, as the one-time fill of the kept figures leaves it out.
      if (Number.isNaN(Date.parse(turn.at))) continue;
      const split = { ...turn, at: quarterOf(turn.at) };
      const key = JSON.stringify([
        split.at,
        split.backlogId,
        split.milestoneId,
        split.runtime,
        split.model,
        split.effort,
      ]);
      counted.set(key, { split, visits: (counted.get(key)?.visits ?? 0) + 1 });
    }
    if (turns.length < PAGE) return counted;
    after = turns[turns.length - 1].id;
  }
}

/**
 * The visits that ran an agent and their time, by quarter row, as the visit writer adds them: a visit that named a model,
 * took input tokens or spent. The rows' `agent_ms` holds the time of every visit, so the agents' time is a column of its own.
 */
async function fillAgentWork(manager: EntityManager): Promise<void> {
  await write(manager, 'UPDATE figure_quarters SET agent_visits = 0, agent_ms_of_agents = 0 WHERE step <> :step', {
    step: PLANNER_STEP,
  });
  await write(
    manager,
    `UPDATE figure_quarters quarter SET agent_visits = work.visits, agent_ms_of_agents = work.ms FROM (
       SELECT to_char(date_trunc('hour', step.at) + floor(extract(minute FROM step.at) / 15) * interval '15 minutes',
                'YYYY-MM-DD"T"HH24:MI:SS.000"Z"') AS at,
              top.backlog_id AS backlog_id, top.milestone_id AS milestone_id, step.step AS step,
              COALESCE(NULLIF(step.runtime, ''), run.runtime) AS runtime, COALESCE(step.model, '') AS model,
              COALESCE(step.effort, '') AS effort, COUNT(*) AS visits, SUM(step.duration_ms) AS ms
       FROM (
         SELECT stat.*, CASE WHEN stat.finished_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}'
                             THEN stat.finished_at::timestamptz AT TIME ZONE 'UTC' END AS at
         FROM step_stats stat
       ) step
         JOIN runs run ON run.id = step.run_id
         JOIN runs top ON top.id = COALESCE(run.parent_run_id, run.id)
       WHERE step.at IS NOT NULL AND (step.model IS NOT NULL OR step.tokens_in > 0 OR step.usd > 0)
       GROUP BY 1, 2, 3, 4, 5, 6, 7
     ) work
     WHERE quarter.at = work.at AND quarter.backlog_id IS NOT DISTINCT FROM work.backlog_id
       AND quarter.milestone_id IS NOT DISTINCT FROM work.milestone_id AND quarter.step = work.step
       AND quarter.runtime = work.runtime AND quarter.model = work.model AND quarter.effort = work.effort`,
  );
}

async function fillPlannerVisits(manager: EntityManager): Promise<void> {
  const counted = await plannerVisits(manager);
  await write(manager, 'UPDATE figure_quarters SET visits = 0, agent_visits = 0 WHERE step = :step', {
    step: PLANNER_STEP,
  });
  for (const { split, visits } of counted.values()) {
    await write(
      manager,
      `INSERT INTO figure_quarters (at, backlog_id, milestone_id, step, runtime, model, effort, visits, agent_visits)
       VALUES (:at, :backlogId, :milestoneId, :step, :runtime, :model, :effort, :visits, :visits)
       ON CONFLICT (at, backlog_id, milestone_id, step, runtime, model, effort)
       DO UPDATE SET visits = excluded.visits, agent_visits = excluded.agent_visits`,
      { ...split, step: PLANNER_STEP, visits },
    );
  }
}

/**
 * Three counts the statistics read that no kept number held: the agents each run's visits ran on, kept on the run's row by
 * the visit writer; the visits of the backlog planner's step, kept on the quarter row of each ended turn by the turn
 * writer; and on each quarter row the visits that ran an agent with their time, kept by both writers. The fill sets them
 * from the stored rows, as the writers would have kept them, so running it again gives the same rows.
 */
export class ShareCounts1801500000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "runs" ADD COLUMN IF NOT EXISTS "runtimes" jsonb NOT NULL DEFAULT '[]'`);
    await queryRunner.query(
      `ALTER TABLE "figure_quarters" ADD COLUMN IF NOT EXISTS "agent_visits" bigint NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "figure_quarters" ADD COLUMN IF NOT EXISTS "agent_ms_of_agents" bigint NOT NULL DEFAULT 0`,
    );
    await fillRunRuntimes(queryRunner.manager);
    await fillAgentWork(queryRunner.manager);
    await fillPlannerVisits(queryRunner.manager);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE "figure_quarters" SET visits = 0 WHERE step = '${PLANNER_STEP}'`);
    await queryRunner.query(`ALTER TABLE "figure_quarters" DROP COLUMN IF EXISTS "agent_visits"`);
    await queryRunner.query(`ALTER TABLE "figure_quarters" DROP COLUMN IF EXISTS "agent_ms_of_agents"`);
    await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN IF EXISTS "runtimes"`);
  }
}
