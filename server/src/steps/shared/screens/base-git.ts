import { baseBranch, baseRef } from '../../../git/base-ref';
import { gitRaw } from '../../../git/git';

/** The output of one git call in `cwd`, or null when git answers with an error: a missing path, ref or commit. */
export async function gitOrNull(cwd: string, args: string[]): Promise<string | null> {
  try {
    return await gitRaw(['-C', cwd, ...args]);
  } catch {
    return null;
  }
}

/** The ref a run's branch is compared with and where it meets it: null without a base ref or a common commit. */
export async function meetingWithBase(
  tree: string,
  prompt: string | null,
): Promise<{ base: string; mergeBase: string } | null> {
  const base = await baseRef(tree, baseBranch(prompt));
  const mergeBase = base ? ((await gitOrNull(tree, ['merge-base', base, 'HEAD']))?.trim() ?? '') : '';
  return base && mergeBase ? { base, mergeBase } : null;
}

/** The lines of a git answer, trimmed, without the empty ones and without a path that leaves the tree. */
export function splitLines(text: string | null): string[] {
  return (text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.includes('..'));
}
