import { writeFile } from 'fs/promises';

import { join } from 'path';
import { databaseEnvText, seedMigratedDatabase } from './migrated-database.spec-helpers';

/** Writes only the supplied settings to `<root>/.env`, and the database of the root (made when it has none); every other setting comes from `defaults.env`. */
export async function writeEnvOverrides(root: string, overrides: Record<string, string>): Promise<void> {
  await seedMigratedDatabase(root);
  const lines = Object.entries({ ...databaseEnvText(root), ...overrides }).map(([key, value]) => `${key}=${value}`);
  await writeFile(join(root, '.env'), `${lines.join('\n')}\n`);
}

/** A fake key for the shipped default runtime, for a scenario that starts a run and needs a model credential. */
export const FAKE_MODEL_KEY = { ANTHROPIC_API_KEY: 'test-anthropic-key' };
