import type { MigrationInterface, QueryRunner } from 'typeorm';
import { recountRuns } from '../kept-figures/recount/run-recount';
import { recountTurns } from '../kept-figures/recount/turn-recount';

const COLUMNS: { table: string; name: string; type: string }[] = [
  { table: 'runs', name: 'tokens', type: 'integer' },
  { table: 'runs', name: 'active_ms', type: 'integer' },
  { table: 'runs', name: 'cpu_peak', type: 'float' },
  { table: 'runs', name: 'mem_peak', type: 'integer' },
  { table: 'runs', name: 'returns', type: 'integer' },
  { table: 'agent_exchanges', name: 'kept', type: 'integer' },
  { table: 'step_stats', name: 'kept', type: 'integer' },
  { table: 'loop_events', name: 'kept', type: 'integer' },
];

/**
 * A run keeps its tokens, active time, peaks and returns, and the rows they come from carry a kept flag. Every
 * figure is counted once from the rows that exist, and the rows counted are marked.
 */
export class KeptFigures1800300000001 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const { table, name, type } of COLUMNS) {
      const columns = (await queryRunner.query(`PRAGMA table_info("${table}")`)) as { name: string }[];
      if (columns.some((existing) => existing.name === name)) continue;
      await queryRunner.query(`ALTER TABLE "${table}" ADD COLUMN "${name}" ${type} NOT NULL DEFAULT (0)`);
    }
    await recountRuns(queryRunner.manager, 'all');
    await recountTurns(queryRunner.manager, 'all');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const { table, name } of [...COLUMNS].reverse()) {
      await queryRunner.query(`ALTER TABLE "${table}" DROP COLUMN "${name}"`);
    }
  }
}
