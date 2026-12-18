import { readFileSync } from 'fs';

/**
 * The database password: `DATABASE_PASSWORD` when set, else the content of the password file the stack's
 * `database-password` service made at the first start, else empty.
 */
export function databasePassword(configured: string | undefined, file: string | undefined): string {
  if (configured) {
    return configured;
  }
  if (!file) {
    return '';
  }
  try {
    return readFileSync(file, 'utf8').trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(
        `The database password file ${file} does not exist. Start the stack with \`docker compose up\`, so that its database-password service writes it, or set DATABASE_PASSWORD.`,
      );
    }
    throw error;
  }
}
