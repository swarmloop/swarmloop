import { existsSync, readdirSync } from 'fs';
import { join } from 'path';

/**
 * The adapters of every folder of `dir` that has an index file exporting `adapter`, by name. A kind of vendor keeps one
 * folder per adapter, so the core finds them by folder and names none of them.
 */
export function adaptersOfFolders<T extends { name: string }>(dir: string): readonly T[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .filter((entry) => ['index.ts', 'index.js'].some((file) => existsSync(join(dir, entry.name, file))))
    .map((entry) => (require(join(dir, entry.name, 'index')) as { adapter: T }).adapter)
    .sort((a, b) => a.name.localeCompare(b.name));
}
