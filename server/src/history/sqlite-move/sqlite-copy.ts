import { copyFile, mkdir, rm, stat } from 'fs/promises';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { freeBytes } from '../../core/files/free-bytes';
import { sqliteMigrationOptions } from '../migrations/sqlite-options';

/** The free bytes of the folder that holds a path. */
export type FreeSpace = (path: string) => Promise<number>;

function dataFolder(root: string): string {
  return join(root, 'data');
}

function copyFolder(root: string): string {
  return join(dataFolder(root), 'sqlite-move');
}

async function sizeOf(file: string): Promise<number | null> {
  try {
    return (await stat(file)).size;
  } catch {
    return null;
  }
}

/**
 * Copies an install's SQLite file (and its -wal) into `<root>/data/sqlite-move/`, replacing what a cut move left,
 * and brings the copy to the last SQLite schema. Returns the copy's path, or null when there is no SQLite file.
 * The original is only read by the file copy and never opened.
 */
export async function prepareSqliteCopy(root: string, free: FreeSpace = freeBytes): Promise<string | null> {
  const original = join(dataFolder(root), 'swarmloop.sqlite');
  const fileSize = await sizeOf(original);
  if (fileSize === null) {
    return null;
  }
  const walSize = (await sizeOf(`${original}-wal`)) ?? 0;
  const needed = fileSize + walSize;
  const available = await free(dataFolder(root));
  if (available < needed) {
    throw new SwarmloopError(
      `Moving the data to PostgreSQL needs ${needed} bytes of free space in ${dataFolder(root)} for a copy of the SQLite file, and ${available} are free. Free that space; the next start tries again.`,
      { category: 'environment' },
    );
  }
  await removeSqliteCopy(root);
  await mkdir(copyFolder(root), { recursive: true });
  const copy = join(copyFolder(root), 'swarmloop.sqlite');
  await copyFile(original, copy);
  if (walSize > 0) {
    await copyFile(`${original}-wal`, `${copy}-wal`);
  }
  const dataSource = await new DataSource(sqliteMigrationOptions(copy)).initialize();
  await dataSource.destroy();
  return copy;
}

/** Removes the work copy. */
export async function removeSqliteCopy(root: string): Promise<void> {
  await rm(copyFolder(root), { recursive: true, force: true });
}
