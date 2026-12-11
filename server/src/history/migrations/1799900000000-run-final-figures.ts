import type { MigrationInterface, QueryRunner } from 'typeorm';

/** A run that is done keeps its own final figures as JSON text. A run stored before has none, and one that is not done never has. A database that `synchronize` built has the column once the entity names it. */
export class RunFinalFigures1799900000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("runs")`)) as { name: string }[];
    if (!columns.some((existing) => existing.name === 'final_figures')) {
      await queryRunner.query(`ALTER TABLE "runs" ADD COLUMN "final_figures" text`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "runs" DROP COLUMN "final_figures"`);
  }
}
