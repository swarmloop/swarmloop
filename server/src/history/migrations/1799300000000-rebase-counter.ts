import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Before the rebase had a counter of its own, an automatic rebase wrote its loop row under the counter `pipeline` with
 * the reason `merge conflict: automatic rebase`. A real CI return writes the reason of its failed jobs ('pipeline
 * failed', the project and job names, or 'CI job … failed; no check covers it'), so the pair tells the two apart. This
 * gives those older rows the counter `rebase`, which every return count leaves out. A row that has the counter keeps it,
 * so a second run changes nothing.
 */
export class RebaseCounter1799300000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE loop_events SET counter = 'rebase' WHERE counter = 'pipeline' AND reason = 'merge conflict: automatic rebase'`,
    );
  }

  async down(): Promise<void> {
    // A row moved here cannot be told apart from one written with the counter, so nothing is moved back.
  }
}
