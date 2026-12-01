import { inside } from './worktree-path';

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
