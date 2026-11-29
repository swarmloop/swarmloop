import type { MigrationInterface, QueryRunner } from 'typeorm';

/** A call row says where its token sums come from: the CLI's final usage, or the figures of the stream lines. A row stored before has neither. A database that `synchronize` built has the column. */
export class AgentCallUsageFrom1798400000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const columns = (await queryRunner.query(`PRAGMA table_info("agent_exchanges")`)) as { name: string }[];
    if (!columns.some((existing) => existing.name === 'usage_from')) {
      await queryRunner.query(`ALTER TABLE "agent_exchanges" ADD COLUMN "usage_from" text`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "agent_exchanges" DROP COLUMN "usage_from"`);
  }
}
