import { readdir } from 'fs/promises';

/** The subfolders of a folder by name, sorted; a missing folder has none. */
export async function subfolders(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** The numbered subfolders of a folder (names of digits only), in ascending order of their number. */
export async function numberedSubfolders(folder: string): Promise<string[]> {
  return (await subfolders(folder)).filter((name) => /^\d+$/.test(name)).sort((a, b) => +a - +b);
}
