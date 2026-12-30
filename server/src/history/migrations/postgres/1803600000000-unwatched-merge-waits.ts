import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The stored merge waits of top-level runs that have no merge request get the `unwatched` flag, so they are done and not
 * active. A run waiting on READY_TO_MERGE with no `merge_request` document has nothing the merge watch can read. A run
 * the watch gave up on already holds MERGE_WATCH_STOPPED and is left as it is.
 */
export class UnwatchedMergeWaits1803600000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE runs
          SET state_reason = jsonb_set(state_reason::jsonb, '{unwatched}', 'true')::text
        WHERE state = 'waiting'
          AND status = 'done'
          AND parent_run_id IS NULL
          AND merge_outcome IS NULL
          AND state_reason::jsonb ->> 'code' = 'READY_TO_MERGE'
          AND NOT EXISTS (
            SELECT 1 FROM documents WHERE documents.run_id = runs.id AND documents.kind = 'merge_request'
          )`,
    );
  }

  async down(): Promise<void> {
    // Empty on purpose: a run stored with no merge request cannot be told from one whose merge is watched once the flag
    // is set, so the flag is not removed.
  }
}
