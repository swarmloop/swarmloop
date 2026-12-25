import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { ChecksReport1801700000000 } from './1801700000000-checks-report';

const AT = '2026-12-20T10:00:00.000Z';

async function insertRun(data: DataSource, key: string, fixesFlaky: string | null): Promise<number> {
  const rows: Array<{ id: string }> = await data.query(
    `INSERT INTO runs (key, status, current_step, runtime, code_host, created_at, updated_at, fixes_flaky)
     VALUES ($1, 'done', 'pipeline', 'claude', 'github', $2, $2, $3) RETURNING id`,
    [key, AT, fixesFlaky],
  );
  return Number(rows[0]?.id);
}

async function insertVisit(data: DataSource, runId: number, step: string, attempt: number, ms: number): Promise<void> {
  await data.query(
    `INSERT INTO step_stats (run_id, step, attempt, started_at, finished_at, duration_ms, status)
     VALUES ($1, $2, $3, $4, $4, $5, 'done')`,
    [runId, step, attempt, AT, ms],
  );
}

async function migrate(data: DataSource): Promise<void> {
  const runner = data.createQueryRunner();
  await new ChecksReport1801700000000().up(runner);
  await runner.release();
}

async function figuresOf(data: DataSource): Promise<Record<string, [number, number]>> {
  const rows: Array<{ key: string; checks_ms: number; ci_ms: number }> = await data.query(
    'SELECT key, checks_ms, ci_ms FROM runs',
  );
  return Object.fromEntries(rows.map((row) => [row.key, [Number(row.checks_ms), Number(row.ci_ms)]]));
}

describe('ChecksReport1801700000000', () => {
  it('sets the checks and CI time of each run from its visits, counts no other step, and gives the same on a second run', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const timed = await insertRun(data, 'timed', 'web');
      await insertRun(data, 'untimed', null);
      await insertVisit(data, timed, 'checks', 1, 1000);
      await insertVisit(data, timed, 'checks', 2, 500);
      await insertVisit(data, timed, 'pipeline', 1, 7000);
      await insertVisit(data, timed, 'implement', 1, 90000);
      await migrate(data);
      const once = await figuresOf(data);
      expect(once).toEqual({ timed: [1500, 7000], untimed: [0, 0] });
      await migrate(data);
      expect(await figuresOf(data)).toEqual(once);
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('keeps the flaky task column of runs and its value', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      await insertRun(data, 'flaky', 'web');
      await migrate(data);
      const rows: Array<{ fixes_flaky: string | null }> = await data.query(
        `SELECT fixes_flaky FROM runs WHERE key = 'flaky'`,
      );
      expect(rows).toEqual([{ fixes_flaky: 'web' }]);
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('adds the check command, run and table columns and the unique indexes of the three tables', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const columns: Array<{ table_name: string; column_name: string }> = await data.query(
        `SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('check_commands', 'runs')`,
      );
      const named = columns.map((column) => `${column.table_name}.${column.column_name}`);
      expect(named).toEqual(
        expect.arrayContaining([
          'check_commands.queued_at',
          'check_commands.cores',
          'check_commands.browser_cores',
          'runs.tunes_checks',
        ]),
      );
      const indexes: Array<{ indexname: string; indexdef: string }> = await data.query(
        `SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ('ci_jobs', 'checks_reports', 'checks_baselines')`,
      );
      const unique = indexes
        .filter((index) => index.indexdef.startsWith('CREATE UNIQUE INDEX'))
        .map((i) => i.indexname);
      expect(unique).toEqual(
        expect.arrayContaining([
          'IDX_ci_jobs_run_project_job',
          'IDX_checks_reports_backlog_key',
          'IDX_checks_baselines_backlog_repository',
        ]),
      );
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});
