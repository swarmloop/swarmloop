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
