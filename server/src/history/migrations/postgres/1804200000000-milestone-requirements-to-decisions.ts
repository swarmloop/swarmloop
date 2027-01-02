import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Each requirement not closed of a milestone not accepted becomes a decision of that milestone, with its whole text,
 * said by the planner: it holds until the milestone is accepted. One that the backlog already holds (same milestone,
 * speaker and text, ended or not) is not written again.
 */
const OPEN_REQUIREMENTS = `
INSERT INTO backlog_decisions (backlog_id, text, who, created_at, milestone, said_by)
SELECT m.backlog_id, r.text, b.owner, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), m.number, 'planner'
FROM backlog_requirements r
JOIN backlog_milestones m ON m.id = r.milestone_id
JOIN backlogs b ON b.id = m.backlog_id
WHERE r.status <> 'closed' AND m.status <> 'accepted'
  AND NOT EXISTS (
    SELECT 1 FROM backlog_decisions d
    WHERE d.backlog_id = m.backlog_id AND d.milestone = m.number AND d.said_by = 'planner' AND d.text = r.text
  )
ORDER BY r.id`;

/**
 * A task that waited for a requirement waits for the tasks that cover it: one dependency row to each unsettled task of
 * its backlog whose covers list the ref, except the task itself. A ref no task covers gives none. A file-chain row to the
 * same task becomes the written dependency, so a later chain pass does not drop the order the ref gave.
 */
const WAITED_TASKS = `
INSERT INTO run_dependencies (run_id, depends_on_run_id, chained)
SELECT DISTINCT waiting.id, covering.id, false
FROM runs waiting
CROSS JOIN LATERAL jsonb_array_elements_text(waiting.depends_refs::jsonb) AS wanted(ref)
JOIN runs covering ON covering.backlog_id = waiting.backlog_id AND covering.id <> waiting.id
WHERE waiting.backlog_id IS NOT NULL AND waiting.task_status IS NULL
  AND covering.task_status IS NULL AND covering.covers::jsonb ? wanted.ref
ON CONFLICT (run_id, depends_on_run_id) DO UPDATE SET chained = false`;

export class MilestoneRequirementsToDecisions1804200000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(OPEN_REQUIREMENTS);
    await queryRunner.query(WAITED_TASKS);
  }

  async down(): Promise<void> {
    // The decisions and the dependency rows are data a person may have changed since; nothing is taken back.
  }
}
