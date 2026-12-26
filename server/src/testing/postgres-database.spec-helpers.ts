import 'reflect-metadata';
import { randomBytes } from 'crypto';
import { tmpdir } from 'os';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';
import { postgresMigrations } from '../history/migrations/postgres';
import { postgresSettings, type PostgresSettings } from './postgres-server.spec-helpers';

const TEMPLATE_KEY = 'SWARMLOOP_TEST_POSTGRES_TEMPLATE';
/** The id of one Jest run, set by the global setup, that every database of the run carries in its name. */
const RUN_KEY = 'SWARMLOOP_TEST_POSTGRES_RUN';
const ADMIN_DATABASE = 'postgres';

export interface PostgresDatabase {
  name: string;
  /** TypeORM options for a data source on this database. */
  options: PostgresConnectionOptions;
  /** Drops the database, whoever still holds a connection to it. */
  close(): Promise<void>;
}

function connectionOptions(settings: PostgresSettings, database: string): PostgresConnectionOptions {
  return {
    type: 'postgres',
    host: settings.host,
    port: settings.port,
    username: settings.user,
    password: settings.password,
    database,
    extra: { max: settings.pool },
  };
}

async function admin<T>(settings: PostgresSettings, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({
    host: settings.host,
    port: settings.port,
    user: settings.user,
    password: settings.password,
    database: ADMIN_DATABASE,
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Creates and migrates the template database every migratedDatabase() clones, and returns its name. */
export async function buildPostgresTemplate(settings: PostgresSettings): Promise<string> {
  const name = `swarmloop_template_${process.pid}`;
  await admin(settings, async (client) => {
    await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await client.query(`CREATE DATABASE "${name}" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
  });
  const dataSource = new DataSource({
    ...connectionOptions(settings, name),
    migrations: postgresMigrations(tmpdir()),
    migrationsRun: true,
  });
  await dataSource.initialize();
  await dataSource.destroy();
  return name;
}

/** Drops the template that buildPostgresTemplate made. */
export async function dropPostgresTemplate(settings: PostgresSettings, name: string): Promise<void> {
  await admin(settings, (client) => client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
}

/**
 * Connections that drop the left-over databases side by side. Each DROP DATABASE forces a checkpoint, and drops that
 * run concurrently share their checkpoints, where serial drops pay one each.
 */
const DROP_LANES = 8;

/** Drops the databases of the run `run` that no test closed, on a server that outlives the run. */
export async function dropRunDatabases(settings: PostgresSettings, run: string): Promise<void> {
  const names = await admin(settings, async (client) => {
    const { rows } = await client.query<{ datname: string }>(`SELECT datname FROM pg_database WHERE datname LIKE $1`, [
      `swarmloop\\_${run}\\_w%`,
    ]);
    return rows.map((row) => row.datname);
  });
  const lanes = Array.from({ length: Math.min(DROP_LANES, names.length) }, (_, lane) =>
    names.filter((_name, index) => index % DROP_LANES === lane),
  );
  await Promise.all(
    lanes.map((lane) =>
      admin(settings, async (client) => {
        for (const name of lane) await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      }),
    ),
  );
}

async function createDatabase(template: string, encoding: string): Promise<PostgresDatabase> {
  const settings = postgresSettings();
  const name = `swarmloop_${process.env[RUN_KEY] ?? process.pid}_w${process.env.JEST_WORKER_ID ?? '0'}_${randomBytes(4).toString('hex')}`;
  await admin(settings, (client) => client.query(`CREATE DATABASE "${name}" TEMPLATE ${template} ${encoding}`));
  return {
    name,
    options: connectionOptions(settings, name),
    close: () =>
      admin(settings, (client) => client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)).then(() => undefined),
  };
}

/** A database cloned from the migrated template, for a test that needs the schema. */
export function migratedDatabase(): Promise<PostgresDatabase> {
  const template = process.env[TEMPLATE_KEY];
  if (!template) {
    throw new Error(`${TEMPLATE_KEY} is not set: the Jest global setup builds the PostgreSQL template.`);
  }
  return createDatabase(`"${template}"`, '');
}

/** An empty database with the C collation, for a spec that runs the migrations itself. */
export function emptyDatabase(): Promise<PostgresDatabase> {
  return createDatabase('template0', `ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
}
