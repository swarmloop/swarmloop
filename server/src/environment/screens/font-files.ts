import { realpathSync } from 'fs';
import { join, sep } from 'path';

/** A file of the worktree by its repository path: null when it is missing or leads out of the worktree. */
export function inside(tree: string, file: string): string | null {
  try {
    const base = realpathSync(tree);
    const real = realpathSync(join(tree, file));
    return real.startsWith(`${base}${sep}`) ? real : null;
  } catch {
    return null;
  }
}

/** The host paths of the font files a project names, or the first one that is not a file of the worktree. */
export function fontFiles(tree: string, fonts: string[]): { files: string[] } | { missing: string } {
  const files: string[] = [];
  for (const font of fonts) {
    const found = inside(tree, font);
    if (!found) {
      return { missing: `font file ${font} is not a file of the worktree` };
    }
    files.push(found);
  }
  return { files };
}
