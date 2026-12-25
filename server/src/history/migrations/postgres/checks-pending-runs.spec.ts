import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { ChecksPendingRuns1801800000000 } from './1801800000000-checks-pending-runs';

async function migrate(data: DataSource): Promise<void> {
  const runner = data.createQueryRunner();
  await new ChecksPendingRuns1801800000000().up(runner);
  await runner.release();
}

describe('ChecksPendingRuns1801800000000', () => {
  it('adds the table of runs the checks report pass has not looked at, and a second run changes nothing', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      await data.query(`INSERT INTO checks_pending_runs (run_id, created_at) VALUES (7, '2026-12-20T10:00:00.000Z')`);
      await migrate(data);
      const columns: Array<{ column_name: string; is_nullable: string }> = await data.query(
        `SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'checks_pending_runs' ORDER BY column_name`,
      );
      expect(columns).toEqual([
        { column_name: 'created_at', is_nullable: 'NO' },
        { column_name: 'run_id', is_nullable: 'NO' },
      ]);
      const rows: Array<{ run_id: string }> = await data.query('SELECT run_id FROM checks_pending_runs');
      expect(rows.map((row) => Number(row.run_id))).toEqual([7]);
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});
