import { join } from 'path';
import { writeEnvOverrides } from '../env.spec-helpers';
import {
  closeMigratedDatabase,
  databaseEnvText,
  hasDatabase,
  registerDatabase,
  seedMigratedDatabase,
} from '../migrated-database.spec-helpers';
import type { PostgresDatabase } from '../postgres-database.spec-helpers';

export const ADMIN_TOKEN = 'test-admin-token';

interface AppEnvironmentOptions {
  env?: Record<string, string>;
  /** No `.env` is written: the isolation values are the launch environment. */
  envFile?: boolean;
  realHost?: boolean;
  /** The database the app runs on, for a spec whose migrations run in the app (an `emptyDatabase()`). Without one the app gets its own migrated database. */
  database?: PostgresDatabase;
}

export interface AppEnvironment {
  isolation: Record<string, string>;
  envFile: string;
  /** Whether this call made the database of the root, so closing the app drops it. */
  madeDatabase: boolean;
}

/** What keeps one app apart from the machine and from other apps: its root, loopback, a free port, the token of the first admin and its database. */
function isolationEnv(root: string, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    SWARMLOOP_API_PORT: '0',
    SWARMLOOP_API_HOST: '127.0.0.1',
    SWARMLOOP_ROOT: root,
    SWARMLOOP_TOKEN: ADMIN_TOKEN,
    ...databaseEnvText(root),
    ...overrides,
  };
}

/** Gives the app its database and writes its isolation settings. */
export async function prepareAppEnvironment(root: string, options: AppEnvironmentOptions): Promise<AppEnvironment> {
  const madeDatabase = !hasDatabase(root);
  if (options.database) registerDatabase(root, options.database);
  else await seedMigratedDatabase(root);
  const hostEnv = options.realHost
    ? { GITLAB_BASE_URL: 'https://gitlab.example', GITLAB_TOKEN: 'token', ...options.env }
    : options.env;
  const isolation = isolationEnv(root, hostEnv);
  if (options.envFile !== false) await writeEnvOverrides(root, isolation);
  return { isolation, envFile: join(root, '.env'), madeDatabase };
}

/** Drops the database of the root when the app made it or owns the root. */
export async function releaseAppDatabase(root: string, environment: AppEnvironment, ownsRoot: boolean): Promise<void> {
  if (ownsRoot || environment.madeDatabase) await closeMigratedDatabase(root);
}
