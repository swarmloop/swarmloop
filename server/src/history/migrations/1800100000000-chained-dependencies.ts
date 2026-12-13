import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A dependency row says whether the file chain made it. A row stored before has no mark: it is marked from the
 * decisions line the chain wrote for it, `<later> depends on <earlier>: both change <file>`, in the same backlog.
 * A database that `synchronize` built has the column once the entity names it.
 */
export class ChainedDependencies1800100000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("run_dependencies")`)) as { name: string }[];
    if (columns.some((existing) => existing.name === 'chained')) return;
    await queryRunner.query(`ALTER TABLE "run_dependencies" ADD COLUMN "chained" boolean NOT NULL DEFAULT (0)`);
    await queryRunner.query(`
      UPDATE "run_dependencies" SET "chained" = 1 WHERE EXISTS (
        SELECT 1 FROM "runs" AS later
        JOIN "runs" AS earlier ON earlier."id" = "run_dependencies"."depends_on_run_id"
        JOIN "backlog_decisions" AS decision ON decision."backlog_id" = later."backlog_id"
        WHERE later."id" = "run_dependencies"."run_id"
          AND earlier."backlog_id" = later."backlog_id"
          AND substr(decision."text", 1, length(later."task_id" || ' depends on ' || earlier."task_id" || ': both change '))
            = later."task_id" || ' depends on ' || earlier."task_id" || ': both change '
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "run_dependencies" DROP COLUMN "chained"`);
  }
}
