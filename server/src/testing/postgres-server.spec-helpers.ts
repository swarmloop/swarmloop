import { execFile } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { createServer } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { Client } from 'pg';

const run = promisify(execFile);

export interface PostgresSettings {
  host: string;
  port: number;
  user: string;
  password: string;
  pool: number;
}

export interface PostgresServer {
  settings: PostgresSettings;
  /** The folder of a private cluster, which stopPostgresCluster stops and removes; unset for a server named by DATABASE_HOST. */
  directory?: string;
}

const CLUSTER_USER = 'swarmloop';
const DEFAULT_POOL = 2;

/** The settings of the server the specs use, read from the same DATABASE_* keys the server reads. */
export function postgresSettings(env: NodeJS.ProcessEnv = process.env): PostgresSettings {
  return {
    host: env.DATABASE_HOST ?? '',
    port: Number(env.DATABASE_PORT ?? 5432),
    user: env.DATABASE_USER ?? CLUSTER_USER,
    password: env.DATABASE_PASSWORD ?? '',
    pool: Number(env.DATABASE_POOL ?? DEFAULT_POOL),
  };
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function missingProgram(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

async function runProgram(program: string, args: string[]): Promise<void> {
  try {
    await run(program, args);
  } catch (error) {
    if (missingProgram(error)) {
      throw new Error(
        `${program} was not found on PATH. Install PostgreSQL 16 or set DATABASE_HOST to a running server.`,
      );
    }
    throw error;
  }
}

async function startCluster(): Promise<PostgresServer> {
  if (process.getuid?.() === 0) {
    throw new Error(
      'PostgreSQL refuses to start as root, and the specs start their own cluster. Run them as another user or set DATABASE_HOST to a running server.',
    );
  }
  const directory = mkdtempSync(join(tmpdir(), 'swarmloop-test-pg-'));
  const data = join(directory, 'data');
  const port = await freePort();
  try {
    await runProgram('initdb', ['-D', data, '-U', CLUSTER_USER, '--auth=trust', '--locale=C', '--encoding=UTF8']);
    const options = `-p ${port} -h 127.0.0.1 -k ${directory} -c fsync=off -c synchronous_commit=off -c full_page_writes=off`;
    await runProgram('pg_ctl', ['start', '-D', data, '-l', join(directory, 'log'), '-w', '-o', options]);
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  return {
    settings: { host: '127.0.0.1', port, user: CLUSTER_USER, password: '', pool: DEFAULT_POOL },
    directory,
  };
}

/**
 * The specs create and drop a database per test, and every DROP DATABASE waits for an immediate checkpoint that flushes
 * and syncs what the clones wrote. A server that waits for its disk makes tests wait seconds under load, so the server
 * the specs use is told not to, as the private cluster is started. A role that may not change it leaves the server as it is.
 */
async function skipDurability(settings: PostgresSettings): Promise<void> {
  const client = new Client({
    host: settings.host,
    port: settings.port,
    user: settings.user,
    password: settings.password,
    database: 'postgres',
  });
  try {
    await client.connect();
    for (const setting of ['fsync = off', 'synchronous_commit = off', 'full_page_writes = off']) {
      await client.query(`ALTER SYSTEM SET ${setting}`);
    }
    await client.query('SELECT pg_reload_conf()');
  } catch {
    // Not a superuser: the durability stays as the server has it.
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Uses the server DATABASE_HOST names, else starts a private cluster with initdb and pg_ctl from PATH. */
export async function startPostgresServer(env: NodeJS.ProcessEnv = process.env): Promise<PostgresServer> {
  if (env.DATABASE_HOST) {
    const settings = postgresSettings(env);
    await skipDurability(settings);
    return { settings };
  }
  return startCluster();
}

/** Stops the private cluster that startPostgresServer started in `directory`, and removes the folder. */
export async function stopPostgresCluster(directory: string): Promise<void> {
  await runProgram('pg_ctl', ['stop', '-D', join(directory, 'data'), '-m', 'immediate', '-w']);
  rmSync(directory, { recursive: true, force: true });
}
