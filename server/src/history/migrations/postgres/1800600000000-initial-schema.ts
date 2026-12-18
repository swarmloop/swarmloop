import type { MigrationInterface, QueryRunner } from 'typeorm';
import { accountTables } from './account-tables';
import { agentCallTables } from './agent-call-tables';
import { backlogTables } from './backlog-tables';
import { runTables } from './run-tables';

const TABLES = [...runTables, ...agentCallTables, ...backlogTables, ...accountTables];

const TABLE_NAMES = TABLES.map((statement) => /^CREATE TABLE "(\w+)"/.exec(statement)?.[1]).filter(
  (name): name is string => name !== undefined,
);

/** The schema as the last SQLite migration leaves it, in PostgreSQL's dialect and without foreign keys, plus commands.seq. */
export class InitialSchema1800600000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const statement of TABLES) {
      await queryRunner.query(statement);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const name of TABLE_NAMES) {
      await queryRunner.query(`DROP TABLE "${name}"`);
    }
  }
}
