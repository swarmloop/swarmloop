import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { addToParent } from '../../kept-figures/figure-writes';
import { StatsPage1803200000000 } from './1803200000000-stats-page';

const INDEXES = [
  'IDX_check_commands_command',
  'IDX_runs_top_cost',
  'IDX_runs_top_returns',
  'IDX_runs_top_time',
  'IDX_runs_top_shell_edits',
];

/** Inserts a run with the columns the table requires; the column of the migration is set only where given. */
async function insertRun(data: DataSource, key: string, parentId: number | null, shellEdits: number): Promise<number> {
  const [row] = await data.query<{ id: number }[]>(
    `INSERT INTO runs (key, status, current_step, runtime, code_host, created_at, updated_at, parent_run_id, shell_edits)
     VALUES ($1, 'done', 'done', 'claude', '', '2026-11-05T00:00:00.000Z', '2026-11-05T00:00:00.000Z', $2, $3)
     RETURNING id`,
    [key, parentId, shellEdits],
  );
  return row.id;
}

describe('StatsPage1803200000000', () => {
  it('fills the parent once with the shell edits of its parts, keeps zeros, and adds the five indexes after down and up', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const runner = data.createQueryRunner();
      await new StatsPage1803200000000().down(runner);
      const epic = await insertRun(data, 'epic', null, 0);
      await insertRun(data, 'part-a', epic, 3);
      await insertRun(data, 'part-b', epic, 4);
      await insertRun(data, 'solo', null, 7);
      await new StatsPage1803200000000().up(runner);
      await runner.release();

      const shells = await data.query<{ key: string; subtasksShellEdits: number }[]>(
        `SELECT key, subtasks_shell_edits AS "subtasksShellEdits" FROM runs ORDER BY key`,
      );
      const indexes = await data.query<{ indexname: string; indexdef: string }[]>(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ANY($1)`,
        [INDEXES],
      );

      expect(shells).toEqual([
        { key: 'epic', subtasksShellEdits: 7 },
        { key: 'part-a', subtasksShellEdits: 0 },
        { key: 'part-b', subtasksShellEdits: 0 },
        { key: 'solo', subtasksShellEdits: 0 },
      ]);
      expect(indexes.map((index) => index.indexname).sort()).toEqual([...INDEXES].sort());
      for (const index of indexes.filter((item) => item.indexname.startsWith('IDX_runs_top_'))) {
        expect(index.indexdef).toContain('parent_run_id IS NULL');
      }
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('lets a part add its figures to its parent while the shell edits column is down', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const runner = data.createQueryRunner();
      await new StatsPage1803200000000().down(runner);
      await runner.release();
      const epic = await insertRun(data, 'epic', null, 0);

      await data.transaction((manager) =>
        addToParent(manager, epic, { usd: 1.5, tokens: 10, returns: 1, activeMs: 100 }),
      );

      const [kept] = await data.query<{ subtasksUsd: number }[]>(
        `SELECT subtasks_usd AS "subtasksUsd" FROM runs WHERE id = $1`,
        [epic],
      );
      expect(kept.subtasksUsd).toBe(1.5);
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});
