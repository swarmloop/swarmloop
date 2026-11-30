import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { historyDatabaseOptions } from '../history.module';

describe('history migrations', () => {
  it('match the entities, so a fresh migrated database needs no schema change', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'swarmloop-drift-'));
    const dataSource = new DataSource(historyDatabaseOptions(directory));
    try {
      await dataSource.initialize();
      const { upQueries } = await dataSource.driver.createSchemaBuilder().log();
      expect(upQueries.map((query) => query.query)).toEqual([]);
    } finally {
      if (dataSource.isInitialized) {
        await dataSource.destroy();
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps backlog_tasks, which no entity maps, for one release and asks for no change to it', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'swarmloop-drift-'));
    const dataSource = new DataSource(historyDatabaseOptions(directory));
    try {
      await dataSource.initialize();
      const kept = await dataSource.query(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'backlog_tasks'`,
      );
      expect(kept).toEqual([{ name: 'backlog_tasks' }]);
      expect(dataSource.entityMetadatas.map((metadata) => metadata.tableName)).not.toContain('backlog_tasks');
    } finally {
      if (dataSource.isInitialized) {
        await dataSource.destroy();
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
