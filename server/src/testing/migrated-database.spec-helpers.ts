import 'reflect-metadata';
import type { SwarmloopEnv } from '../config/env/env';
import { migratedDatabase, type PostgresDatabase } from './postgres-database.spec-helpers';
import { postgresSettings } from './postgres-server.spec-helpers';

type DatabaseEnv = Pick<
  SwarmloopEnv,
  'DATABASE_HOST' | 'DATABASE_PORT' | 'DATABASE_NAME' | 'DATABASE_USER' | 'DATABASE_PASSWORD' | 'DATABASE_POOL'
>;

const databases = new Map<string, PostgresDatabase>();

/** Gives `root` its own migrated PostgreSQL database, unless it has one, and returns it. */
export async function seedMigratedDatabase(root: string): Promise<PostgresDatabase> {
  const existing = databases.get(root);
  if (existing) return existing;
  const created = await migratedDatabase();
  databases.set(root, created);
  return created;
}

/** Makes `database` the one of `root`, for a spec that built its own (an empty one the migrations run on). */
export function registerDatabase(root: string, database: PostgresDatabase): void {
  databases.set(root, database);
}

/** Whether `root` has a database of its own. */
export function hasDatabase(root: string): boolean {
  return databases.has(root);
}

/** Drops the database of `root`, if it has one. */
export async function closeMigratedDatabase(root: string): Promise<void> {
  const database = databases.get(root);
  databases.delete(root);
  await database?.close();
}

/** The DATABASE_* settings that point an app on `root` at its database. */
export function databaseEnv(root: string): DatabaseEnv {
  const database = databases.get(root);
  if (!database) throw new Error(`No test database is registered for ${root}: seed one first.`);
  const settings = postgresSettings();
  return {
    DATABASE_HOST: settings.host,
    DATABASE_PORT: settings.port,
    DATABASE_NAME: database.name,
    DATABASE_USER: settings.user,
    DATABASE_PASSWORD: settings.password,
    DATABASE_POOL: settings.pool,
  };
}

/** The DATABASE_* settings of `root` as the text of an env file's values; none when `root` has no database. */
export function databaseEnvText(root: string): Record<string, string> {
  if (!databases.has(root)) return {};
  return Object.fromEntries(Object.entries(databaseEnv(root)).map(([key, value]) => [key, String(value)]));
}
