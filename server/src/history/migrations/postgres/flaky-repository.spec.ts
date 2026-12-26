import { DataSource } from 'typeorm';
import { migratedDatabase } from '../../../testing/postgres-database.spec-helpers';
import { FlakyRepository1802400000000 } from './1802400000000-flaky-repository';

const AT = '2026-12-20T10:00:00.000Z';

async function insertFlaky(data: DataSource, project: string, repository: string | null): Promise<void> {
  await data.query(
    `INSERT INTO flaky_tests (run_id, project, repository, test, ref, failed_log, passed_log, created_at)
     VALUES ('PROJ-1', $1, $2, 'unit', 'main', 'red', 'green', $3)`,
    [project, repository, AT],
  );
}

describe('FlakyRepository1802400000000', () => {
  it('gives each finding recorded before it the repository of its project, and leaves one that has its own', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      await insertFlaky(data, 'billing-api', null);
      await insertFlaky(data, 'group/demo', 'demo');
      const runner = data.createQueryRunner();
      await new FlakyRepository1802400000000().up(runner);
      await new FlakyRepository1802400000000().up(runner);
      await runner.release();
      const rows: Array<{ project: string; repository: string }> = await data.query(
        'SELECT project, repository FROM flaky_tests ORDER BY id',
      );
      expect(rows).toEqual([
        { project: 'billing-api', repository: 'billing-api' },
        { project: 'group/demo', repository: 'demo' },
      ]);
    } finally {
      await data.destroy();
      await own.close();
    }
  });

  it('indexes the findings by repository and time', async () => {
    const own = await migratedDatabase();
    const data = await new DataSource({ ...own.options }).initialize();
    try {
      const rows: Array<{ indexdef: string }> = await data.query(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'IDX_flaky_tests_repository_created'`,
      );
      expect(rows[0]?.indexdef).toContain('(repository, created_at)');
    } finally {
      await data.destroy();
      await own.close();
    }
  });
});
