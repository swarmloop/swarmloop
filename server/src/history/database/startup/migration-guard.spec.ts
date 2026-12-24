import 'reflect-metadata';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource, type MigrationInterface, type QueryRunner } from 'typeorm';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import {
  emptyDatabase,
  migratedDatabase,
  type PostgresDatabase,
} from '../../../testing/postgres-database.spec-helpers';
import { postgresMigrations } from '../../migrations/postgres';
import { GuardedDataSource } from '../guarded-data-source';
import type { Dump } from './postgres-dump';

/** A newer version: `count` more migrations than the current list. */
function release(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const timestamp = 1900000000000 + index;
    return class implements MigrationInterface {
      name = `Later${timestamp}`;
      async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "later_${timestamp}" ("id" integer)`);
      }
      async down(): Promise<void> {}
    };
  });
}

describe('migration guard', () => {
  let directory: string;
  let database: PostgresDatabase;
  let clock: FakeClock;
  let dumps: { database: unknown; file: string }[];
  let fail: Error | null;

  /** A dump that writes a marker file, so no pg_dump runs here. */
  const dump: Dump = async (options, file) => {
    if (fail) throw fail;
    dumps.push({ database: options.database, file });
    writeFileSync(file, 'dump');
  };

  async function start(later = 0): Promise<void> {
    clock.advance(1000);
    const dataSource = new GuardedDataSource(
      { ...database.options, migrations: [...postgresMigrations(directory), ...release(later)], migrationsRun: true },
      join(directory, 'data'),
      clock,
      dump,
    );
    try {
      await dataSource.initialize();
    } finally {
      if (dataSource.isInitialized) await dataSource.destroy();
    }
  }

  async function tables(): Promise<string[]> {
    const dataSource = await new DataSource(database.options).initialize();
    try {
      const found = await dataSource.query<{ table_name: string }[]>(
        'SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()',
      );
      return found.map((row) => row.table_name);
    } finally {
      await dataSource.destroy();
    }
  }

  function backups(): string[] {
    const folder = join(directory, 'data', 'backups');
    return existsSync(folder) ? readdirSync(folder).filter((name) => /\.(dump|sqlite(\.gz)?)$/.test(name)) : [];
  }

  /** A backup of an older version, with its time in the name. */
  function oldBackup(time: string, extension = 'sqlite'): string {
    const name = `swarmloop-${time}.${extension}`;
    mkdirSync(join(directory, 'data', 'backups'), { recursive: true });
    writeFileSync(join(directory, 'data', 'backups', name), 'old database');
    return name;
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'swarmloop-guard-'));
    clock = new FakeClock();
    dumps = [];
    fail = null;
  });

  afterEach(async () => {
    await database.close();
    rmSync(directory, { recursive: true, force: true });
  });

  describe('on an empty database', () => {
    beforeEach(async () => {
      database = await emptyDatabase();
    });

    it('makes no dump for a fresh database', async () => {
      await start();

      expect(dumps).toEqual([]);
      expect(existsSync(join(directory, 'data', 'backups'))).toBe(false);
      expect(await tables()).toContain('runs');
    });
  });

  describe('on a migrated database', () => {
    beforeEach(async () => {
      database = await migratedDatabase();
    });

    it('dumps an existing database into data/backups before a pending migration', async () => {
      await start(1);

      const [file] = backups();
      expect(file).toMatch(/^swarmloop-\d{4}-\d\d-\d\dT.+\.dump$/);
      expect(dumps).toEqual([{ database: database.name, file: join(directory, 'data', 'backups', file) }]);
      expect(readFileSync(dumps[0].file, 'utf8')).toBe('dump');
      expect(await tables()).toContain('later_1900000000000');
    });

    it('does not migrate when the dump fails, and says what failed and that nothing was migrated', async () => {
      fail = new SwarmloopError('pg_dump failed (no server), so nothing was migrated');

      await expect(start(1)).rejects.toThrow('nothing was migrated');

      expect(await tables()).not.toContain('later_1900000000000');
    });

    it('stops the start with what failed and that nothing was migrated when the backup folder cannot be made', async () => {
      mkdirSync(join(directory, 'data'), { recursive: true });
      writeFileSync(join(directory, 'data', 'backups'), 'a file where the folder should be');

      await expect(start(1)).rejects.toThrow('nothing was migrated');

      expect(dumps).toEqual([]);
      expect(await tables()).not.toContain('later_1900000000000');
    });

    it('refuses an older server on a newer database and names the dump and its restore command', async () => {
      await start(1);
      const [file] = backups();

      const refused = start();

      await expect(refused).rejects.toThrow(file);
      await expect(refused).rejects.toThrow(
        `pg_restore --clean --if-exists -h ${String(database.options.host)} -p ${String(database.options.port)} -U ${String(database.options.username)} -d ${database.name} ${join(directory, 'data', 'backups', file)}`,
      );
      await expect(refused).rejects.toThrow('Later1900000000000');
    });

    it('starts the same version again without a second dump', async () => {
      await start(1);
      await start(1);

      expect(dumps).toHaveLength(1);
    });

    it('keeps the last 3 dumps', async () => {
      for (let later = 1; later <= 5; later += 1) {
        await start(later);
      }

      expect(backups()).toHaveLength(3);
    });

    it('keeps the newest 3 across dumps and old sqlite backups, with their session folders', async () => {
      const oldest = oldBackup('2020-01-01T00-00-00-000Z');
      oldBackup('2020-01-02T00-00-00-000Z', 'sqlite.gz');
      mkdirSync(join(directory, 'data', 'backups', oldest.replace('.sqlite', '.sessions')));

      await start(1);
      await start(2);

      expect(backups()).toHaveLength(3);
      expect(backups().some((name) => name.includes('2020-01-01'))).toBe(false);
      expect(existsSync(join(directory, 'data', 'backups', oldest.replace('.sqlite', '.sessions')))).toBe(false);
    });

    it('compresses an old plain backup on start, even when no migration is due', async () => {
      const name = oldBackup('2025-01-01T00-00-00-000Z');

      await start();

      expect(backups()).toEqual([`${name}.gz`]);
    });
  });
});
