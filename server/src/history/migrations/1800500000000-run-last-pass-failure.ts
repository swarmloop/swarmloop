import type { MigrationInterface, QueryRunner } from 'typeorm';

/** A run records the failure of its last pass while it waits, so its page and the run list can show it. */
export class RunLastPassFailure1800500000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("runs")`)) as { name: string }[];
    if (!columns.some((existing) => existing.name === 'last_pass_failure')) {
      await queryRunner.query(`ALTER TABLE "runs" ADD COLUMN "last_pass_failure" text`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN "last_pass_failure"`);
  }
}
