import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';

const SINCE = '2026-12-20T10:00:00.000Z';

async function insertRun(data: DataSource, key: string): Promise<number> {
  const inserted: Array<{ id: string }> = await data.query(
    `INSERT INTO runs (key, status, current_step, runtime, code_host, created_at, updated_at, state)
     VALUES ($1, 'running', 'implement', 'claude', 'github', $2, $2, 'working') RETURNING id`,
    [key, SINCE],
  );
  return Number(inserted[0].id);
}

/** Stores a step row with only a run, a step and a status: an open row, which has no visit. */
async function insertOpenRow(data: DataSource, runId: number, step: string, status: string): Promise<void> {
  await data.query(`INSERT INTO step_stats (run_id, step, status) VALUES ($1, $2, $3)`, [runId, step, status]);
}

describe('open step rows', () => {
  it('store a row with no visit, and hold one open row per run and step', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const run = await insertRun(data, 'open-rows');
      const other = await insertRun(data, 'other-run');
      await insertOpenRow(data, run, 'implement', 'preparing');
      await expect(insertOpenRow(data, run, 'implement', 'running')).rejects.toThrow(/IDX_step_stats_open/);
      await insertOpenRow(data, run, 'checks', 'preparing');
      await insertOpenRow(data, other, 'implement', 'preparing');
      await data.query(
        `INSERT INTO step_stats (run_id, step, status, attempt, started_at, finished_at, duration_ms)
         VALUES ($1, 'implement', 'done', 1, $2, $2, 0)`,
        [run, SINCE],
      );
      const rows: Array<{ count: string }> = await data.query(
        `SELECT COUNT(*) AS count FROM step_stats WHERE run_id = $1`,
        [run],
      );
      expect(Number(rows[0].count)).toBe(3);
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});
