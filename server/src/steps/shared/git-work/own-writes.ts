import { readFile } from 'fs/promises';
import { join } from 'path';

/** The changed paths that are not the run's own writes: not in `own`, or in it with other content (a removal is content `null`). */
export async function foreignPaths(
  tree: string,
  paths: string[],
  own: ReadonlyMap<string, string | null>,
): Promise<string[]> {
  const foreign: string[] = [];
  for (const path of paths) {
    const html = own.get(path);
    if (html === undefined || (await readText(join(tree, path))) !== html) {
      foreign.push(path);
    }
  }
  return foreign;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}
