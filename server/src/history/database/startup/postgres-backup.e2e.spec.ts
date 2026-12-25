import 'reflect-metadata';
import { execFile } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { DataSource, type MigrationInterface, type QueryRunner } from 'typeorm';
import { emptyDatabase, type PostgresDatabase } from '../../../testing/postgres-database.spec-helpers';
import { postgresSettings } from '../../../testing/postgres-server.spec-helpers';
import { postgresMigrations } from '../../migrations/postgres';
import { GuardedDataSource } from '../guarded-data-source';
import { dumpDatabase, postgresTool, type Dump } from './postgres-dump';

const run = promisify(execFile);

/** A newer version: one more migration than the current list. */
class Later1900000000000 implements MigrationInterface {
  name = 'Later1900000000000';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "later" ("id" integer)`);
  }
  async down(): Promise<void> {}
}

async function serverVersion(database: PostgresDatabase): Promise<{ server_version_num: string }> {
  const data = await new DataSource(database.options).initialize();
  try {
    const [row] = await data.query<{ server_version_num: string }[]>('SHOW server_version_num');
    return row;
  } finally {
    await data.destroy();
  }
}

async function counts(database: PostgresDatabase): Promise<Record<string, number>> {
  const data = await new DataSource(database.options).initialize();
  try {
    const tables = await data.query<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`,
    );
    const found: Record<string, number> = {};
    for (const { table_name: name } of tables) {
      const [{ count }] = await data.query<{ count: number }[]>(`SELECT COUNT(*) AS count FROM "${name}"`);
      found[name] = Number(count);
    }
    return found;
  } finally {
    await data.destroy();
  }
}

describe('the dump before a migration', () => {
  let directory: string;
  let database: PostgresDatabase;
  const extra: PostgresDatabase[] = [];

  /** Starts the data source with the migrations of this version and `later` more, through the real pg_dump. */
  async function start(options = database.options, later = 0, dump?: Dump): Promise<void> {
    const data = new GuardedDataSource(
      {
        ...options,
        migrationsRun: true,
        migrations: [...postgresMigrations(directory), ...(later ? [Later1900000000000] : [])],
      },
      join(directory, 'data'),
      undefined,
      dump,
    );
    try {
      await data.initialize();
    } finally {
      if (data.isInitialized) await data.destroy();
    }
  }

  const dumps = () => readdirSync(join(directory, 'data', 'backups')).filter((name) => name.endsWith('.dump'));

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'swarmloop-backup-'));
    database = await emptyDatabase();
    await start();
  });

  afterEach(async () => {
    await database.close();
    for (const other of extra.splice(0)) await other.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('writes a pg_dump into data/backups, keeps the last 3 with the old backups counted, and restores to the same row counts', async () => {
    const backups = join(directory, 'data', 'backups');
    mkdirSync(backups, { recursive: true });
    for (const time of ['2020-01-01T00-00-00-000Z', '2020-01-02T00-00-00-000Z', '2020-01-03T00-00-00-000Z']) {
      writeFileSync(join(backups, `swarmloop-${time}.sqlite.gz`), 'old');
      mkdirSync(join(backups, `swarmloop-${time}.sessions`));
    }
    const data = await new DataSource(database.options).initialize();
    await data.query(`INSERT INTO "server_settings" ("key", "value") VALUES ('a', '1')`);
    await data.destroy();
    const expected = await counts(database);

    await start(database.options, 1);

    const [dump] = dumps();
    expect(dumps()).toHaveLength(1);
    expect(existsSync(join(backups, 'swarmloop-2020-01-01T00-00-00-000Z.sessions'))).toBe(false);
    expect(existsSync(join(backups, 'swarmloop-2020-01-03T00-00-00-000Z.sessions'))).toBe(true);
    expect(readdirSync(backups).filter((name) => /\.(dump|sqlite\.gz)$/.test(name))).toHaveLength(3);
    const restored = await emptyDatabase();
    extra.push(restored);
    const settings = postgresSettings();
    const major = Math.floor(Number((await serverVersion(database)).server_version_num) / 10000);
    await run(
      await postgresTool('pg_restore', major),
      ['-h', settings.host, '-p', String(settings.port), '-U', settings.user, '-d', restored.name, join(backups, dump)],
      { env: { ...process.env, PGPASSWORD: settings.password } },
    );
    expect(await counts(restored)).toEqual(expected);
  });

  it('stops the start with what failed and that nothing was migrated, and never shows the password', async () => {
    // The data source reaches the server; only the dump's own connection is refused.
    const refused: Dump = (options, file, major) => dumpDatabase({ ...options, port: 1 }, file, major);
    let message = '';
    try {
      await start(database.options, 1, refused);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('pg_dump failed');
    expect(message).toContain('nothing was migrated');
    const { password } = postgresSettings();
    if (password !== '') expect(message).not.toContain(password);
    expect(await counts(database)).not.toHaveProperty('later');
  });
});
