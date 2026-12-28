import type { MigrationInterface, QueryRunner } from 'typeorm';
import { write } from '../../database/raw-query';
import { PLANNER_STEP } from '../../../contract/steps/steps';
import { LIMIT_VISIT } from '../../kept-figures/figure-writes';

/**
 * Recomputes the agent visits of each quarter row and their time from the stored step rows, by the rule the visit writer
 * keeps them by: a visit that named a model, took input tokens or spent, and did not end on a provider limit. The planner
 * turns' rows stay as the turn writer keeps them.
 */
export class CountedAgentVisits1801600000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const manager = queryRunner.manager;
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
           AND NOT (step.status = :limitStatus AND step.kill_reason IS NOT DISTINCT FROM :limitKill)
         GROUP BY 1, 2, 3, 4, 5, 6, 7
       ) work
       WHERE quarter.at = work.at AND quarter.backlog_id IS NOT DISTINCT FROM work.backlog_id
         AND quarter.milestone_id IS NOT DISTINCT FROM work.milestone_id AND quarter.step = work.step
         AND quarter.runtime = work.runtime AND quarter.model = work.model AND quarter.effort = work.effort`,
      { limitStatus: LIMIT_VISIT.status, limitKill: LIMIT_VISIT.killReason },
    );
  }

  async down(): Promise<void> {
    // The counts stay as the visit writer keeps them.
  }
}
