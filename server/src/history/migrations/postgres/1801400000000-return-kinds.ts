import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The loop counters that are no return of a step: the merge watch, the CI wait, the stall pass and the rebase. */
const NOT_RETURNS = ["'merge-watch'", "'ci-wait'", "'stall'", "'rebase'"].join(', ');

/**
 * The returns of each scope by kind, kept in the scope's totals beside the returns by loop counter: a return recorded
 * under `implement` for a failed required check is of the kind `checks`, which the counter alone does not say. The fill
 * counts the loop rows of each scope's runs, a subtask's under its top-level run's scope, as the writer of a return adds
 * them, so running it again gives the same counts.
 */
export class ReturnKinds1801400000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "figure_totals" ADD COLUMN IF NOT EXISTS "kinds" jsonb NOT NULL DEFAULT '{}'`);
    await queryRunner.query(
      `UPDATE figure_totals SET kinds = COALESCE((
         SELECT jsonb_object_agg(counted.kind, counted.returns) FROM (
           SELECT CASE WHEN ev.counter = 'implement' AND ev.reason = 'required checks failed' THEN 'checks'
                       ELSE ev.counter END AS kind, COUNT(*) AS returns
           FROM loop_events ev
             JOIN runs run ON run.id = ev.run_id
             JOIN runs top ON top.id = COALESCE(run.parent_run_id, run.id)
           WHERE ev.counter NOT IN (${NOT_RETURNS}) AND (
             figure_totals.scope = 'all'
             OR figure_totals.scope = 'backlog:' || top.backlog_id
             OR figure_totals.scope = 'milestone:' || top.milestone_id
             OR (top.milestone_id IS NULL AND figure_totals.scope = 'items:' || top.backlog_id)
           )
           GROUP BY 1
         ) counted
       ), '{}'::jsonb)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "figure_totals" DROP COLUMN IF EXISTS "kinds"`);
  }
}
