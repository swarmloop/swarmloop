import 'reflect-metadata';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { SwarmloopConfigModule } from '../config/config.module';
import { HistoryModule } from '../history/history.module';
import { postgresMigrations } from '../history/migrations/postgres';
import { writeEnvOverrides } from './env.spec-helpers';
import { closeMigratedDatabase, databaseEnv, seedMigratedDatabase } from './migrated-database.spec-helpers';

let root: string;

async function boot(): Promise<{ dataSource: DataSource; close: () => Promise<void> }> {
  await writeEnvOverrides(root, { SWARMLOOP_ROOT: root });
  const module = await Test.createTestingModule({
    imports: [SwarmloopConfigModule.forRoot(join(root, '.env')), HistoryModule],
  }).compile();
  return { dataSource: module.get(DataSource), close: () => module.close() };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'swarmloop-migrated-database-'));
});

afterEach(async () => {
  await closeMigratedDatabase(root);
  rmSync(root, { recursive: true, force: true });
});

describe('migrated test database', () => {
  it('a seeded root boots with every migration recorded and none left to run', async () => {
    await seedMigratedDatabase(root);
    const { dataSource, close } = await boot();
    try {
      const rows: unknown[] = await dataSource.query('SELECT * FROM migrations');
      expect(rows).toHaveLength(postgresMigrations(root).length);
      expect(await dataSource.showMigrations()).toBe(false);
    } finally {
      await close();
    }
    expect(existsSync(join(root, 'data', 'swarmloop.sqlite'))).toBe(false);
  });

  it('gives each root its own database, and the same one on a second call', async () => {
    const other = mkdtempSync(join(tmpdir(), 'swarmloop-migrated-database-'));
    try {
      const first = await seedMigratedDatabase(root);
      const second = await seedMigratedDatabase(other);
      expect(second.name).not.toBe(first.name);
      expect(await seedMigratedDatabase(root)).toBe(first);
      expect(databaseEnv(root).DATABASE_NAME).toBe(first.name);
    } finally {
      await closeMigratedDatabase(other);
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('drops the database when it is closed', async () => {
    const database = await seedMigratedDatabase(root);
    await closeMigratedDatabase(root);
    expect(() => databaseEnv(root)).toThrow('No test database is registered');
    await expect(new DataSource(database.options).initialize()).rejects.toThrow(/does not exist/);
  });
});
