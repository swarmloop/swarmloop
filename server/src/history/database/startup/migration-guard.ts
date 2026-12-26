import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from 'fs';
import { basename, join } from 'path';
import { pipeline } from 'stream/promises';
import { createGzip } from 'zlib';
import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { rows } from '../raw-query';
import { backupFailed, dumpDatabase, type Dump } from './postgres-dump';

const BACKUPS = 'backups';
const KEPT_BACKUPS = 3;
const BACKUP_FILE = /^swarmloop-.+\.(dump|sqlite(\.gz)?)$/;
/** `2026-01-01T00-00-00-000Z`: the same length for every backup, so the names sort by time. */
const TIME_LENGTH = 24;

const logger = new Logger('MigrationGuard');

/** A backup's name without `.dump`, `.sqlite.gz` or `.sqlite`: the stem its `.sessions` folder shares. */
function stemOf(name: string): string {
  return name.replace(/\.(dump|sqlite(\.gz)?)$/, '');
}

function backupTime(file: string): string {
  return stemOf(basename(file)).slice(-TIME_LENGTH);
}

/** The backup files in `data/backups`, newest first. */
function listBackups(directory: string): string[] {
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory)
    .filter((name) => BACKUP_FILE.test(name))
    .sort((a, b) => backupTime(b).localeCompare(backupTime(a)));
}

async function tableExists(dataSource: DataSource, name: string): Promise<boolean> {
  const found = await rows(
    dataSource,
    'SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = :name',
    { name },
  );
  return found.length > 0;
}

async function unknownMigrations(dataSource: DataSource): Promise<string[]> {
  if (!(await tableExists(dataSource, 'migrations'))) {
    return [];
  }
  const known = new Set(dataSource.migrations.map((migration) => migration.name ?? migration.constructor.name));
  const applied = await dataSource.query<{ name: string }[]>(`SELECT name FROM migrations`);
  return applied.map((row) => row.name).filter((name) => !known.has(name));
}

/** The command that restores a dump into the database: pg_restore reads the password from PGPASSWORD, so it is not here. */
function restoreCommand(dump: string, options: PostgresConnectionOptions): string {
  return `pg_restore --clean --if-exists -h ${options.host} -p ${options.port} -U ${options.username} -d ${options.database} ${dump}`;
}

function refuse(unknown: string[], backups: string, options: PostgresConnectionOptions): SwarmloopError {
  const newest = listBackups(backups).find((name) => name.endsWith('.dump'));
  const restore = newest
    ? `To run this version, restore the backup ${join(backups, newest)} with \`${restoreCommand(join(backups, newest), options)}\`; otherwise start the newer version.`
    : `No backup is in ${backups}: start the newer version.`;
  return new SwarmloopError(
    `The database was migrated by a newer version: this server does not know its migrations ${unknown.join(', ')}. ${restore}`,
  );
}

async function gzipFile(source: string, destination: string): Promise<void> {
  try {
    await pipeline(createReadStream(source), createGzip(), createWriteStream(destination));
  } catch (error) {
    rmSync(destination, { force: true });
    throw error;
  }
}

async function backUp(
  dataSource: DataSource,
  options: PostgresConnectionOptions,
  data: string,
  now: string,
  dump: Dump,
): Promise<void> {
  const backups = join(data, BACKUPS);
  try {
    mkdirSync(backups, { recursive: true });
  } catch (error) {
    throw backupFailed(
      `the backup folder ${backups} cannot be made (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const [{ server_version_num: version }] = await rows<{ server_version_num: string }>(
    dataSource,
    'SHOW server_version_num',
  );
  await dump(
    options,
    join(backups, `swarmloop-${now.replace(/[:.]/g, '-')}.dump`),
    Math.floor(Number(version) / 10000),
  );
}

/** Gzips the plain backups of older versions, one at a time. A failure is logged and never blocks the start. */
async function compressOldBackups(backups: string): Promise<void> {
  const names = listBackups(backups);
  for (const name of names.filter((file) => file.endsWith('.sqlite'))) {
    const plain = join(backups, name);
    try {
      if (!names.includes(`${name}.gz`)) {
        await gzipFile(plain, `${plain}.gz`);
      }
      rmSync(plain, { force: true });
    } catch (error) {
      logger.warn(`backup ${name} was not compressed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** Keeps the newest backups, with their `.sessions` folders. */
function pruneBackups(backups: string): void {
  for (const stale of listBackups(backups).slice(KEPT_BACKUPS)) {
    rmSync(join(backups, stale), { force: true });
    rmSync(join(backups, `${stemOf(stale)}.sessions`), { recursive: true, force: true });
  }
}

/**
 * Runs before every migration. A server refuses a database that a newer version migrated, and a database that has
 * data is dumped first. A failed dump throws, so nothing migrates without one.
 */
export async function guardMigration(
  dataSource: DataSource,
  data: string,
  now: string,
  dump: Dump = dumpDatabase,
): Promise<void> {
  const options = dataSource.options as PostgresConnectionOptions;
  const unknown = await unknownMigrations(dataSource);
  if (unknown.length > 0) {
    throw refuse(unknown, join(data, BACKUPS), options);
  }
  if ((await tableExists(dataSource, 'runs')) && (await dataSource.showMigrations())) {
    await backUp(dataSource, options, data, now, dump);
  }
  await compressOldBackups(join(data, BACKUPS));
  pruneBackups(join(data, BACKUPS));
}
