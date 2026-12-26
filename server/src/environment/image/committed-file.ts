import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { git, gitDetail } from '../../git/git';

/** The text of a file at a revision, or null when the revision has no such file. */
export async function committedFile(repoPath: string, path: string, ref: string): Promise<string | null> {
  let listed: string;
  try {
    listed = await git(['-C', repoPath, 'ls-tree', '--name-only', ref, '--', path]);
  } catch (error) {
    throw new SwarmloopError(`Cannot read project environment at ${ref}: ${gitDetail(error)}`);
  }
  if (listed.trim() === '') {
    return null;
  }
  return git(['-C', repoPath, 'show', `${ref}:${path}`]);
}

/** Which of the paths a revision has as files, with one git read. No call is made for an empty list. */
export async function committedFiles(repoPath: string, paths: string[], ref: string): Promise<Set<string>> {
  if (paths.length === 0) {
    return new Set();
  }
  try {
    const listed = await git(['-C', repoPath, 'ls-tree', '-r', '--name-only', ref, '--', ...paths]);
    return new Set(listed.split('\n').filter((line) => line !== ''));
  } catch (error) {
    throw new SwarmloopError(`Cannot read project environment at ${ref}: ${gitDetail(error)}`);
  }
}
