import { lstat } from 'fs/promises';
import { join } from 'path';

/**
 * Whether no part of the repository-relative path is a symlink in the worktree. The agent controls the worktree, and
 * a link there could make the server write or the renderer read a host file outside it. A part that does not exist yet is fine.
 */
export async function freeOfLinks(tree: string, path: string): Promise<boolean> {
  let at = tree;
  for (const part of path.split('/').filter(Boolean)) {
    at = join(at, part);
    try {
      if ((await lstat(at)).isSymbolicLink()) return false;
    } catch {
      return true;
    }
  }
  return true;
}
