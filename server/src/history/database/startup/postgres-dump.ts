import { execFile } from 'child_process';
import { access, rm } from 'fs/promises';
import { promisify } from 'util';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';
import { rawEnv } from '../../../config/env/process-env';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';

const run = promisify(execFile);

/** Writes a dump of the database at `options` to `file`, with the client tools of the server's `major` version; throws when it cannot. */
export type Dump = (options: PostgresConnectionOptions, file: string, major: number) => Promise<void>;

/**
 * The client tool of the server's own major version: a dump of a newer client does not restore on an older server.
 * The packaged folder of that major is used when it exists, else the name on PATH (the image carries one version).
 */
export async function postgresTool(name: string, major: number): Promise<string> {
  const packaged = `/usr/lib/postgresql/${major}/bin/${name}`;
  try {
    await access(packaged);
    return packaged;
  } catch {
    return name;
  }
}

function printed(error: unknown): string {
  const { stderr, message } = error as { stderr?: string; message?: string };
  return (stderr?.trim() || message || String(error)).trim();
}

/**
 * pg_dump in its custom format, which pg_restore reads. The password goes only in PGPASSWORD: never in the arguments,
 * the message or a log.
 */
export const dumpDatabase: Dump = async (options, file, major) => {
  const args = ['-Fc', '-h', String(options.host), '-p', String(options.port), '-U', String(options.username)];
  try {
    await run(await postgresTool('pg_dump', major), [...args, '-d', String(options.database), '-f', file], {
      env: { ...rawEnv(), PGPASSWORD: options.password === undefined ? '' : String(options.password) },
    });
  } catch (error) {
    await rm(file, { force: true });
    throw backupFailed(`pg_dump failed (${printed(error)})`);
  }
};

/** The stop of a start whose backup failed: what failed, and that nothing was migrated. */
export function backupFailed(what: string): SwarmloopError {
  return new SwarmloopError(
    `The database was not migrated: ${what}, so nothing was migrated and nothing was changed. Fix that, then start again.`,
  );
}
