import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { git, gitDetail, gitUnrecorded } from '../../git/git';

/** One git read of a checkout: the run's transcript records it, or it does not. */
type GitRead = (args: string[]) => Promise<string>;

const recorded: GitRead = (args) => git(args);
/** The read of the naming and the rules, which walk a checkout and are not run commands of the transcript. */
export const unrecordedRead: GitRead = (args) => gitUnrecorded(args);

/** The `ls-tree` of one path at a revision, with the options it is asked with. */
async function listed(
  repoPath: string,
  path: string,
  ref: string,
  options: string[],
  read: GitRead = recorded,
): Promise<string> {
  try {
    return await read(['-C', repoPath, 'ls-tree', ...options, ref, '--', path]);
  } catch (error) {
    throw new SwarmloopError(`Cannot read project environment at ${ref}: ${gitDetail(error)}`);
  }
}

/** The text of a file at a revision, or null when the revision has no such file. */
export async function committedFile(repoPath: string, path: string, ref: string): Promise<string | null> {
  if ((await listed(repoPath, path, ref, ['--name-only'])).trim() === '') {
    return null;
  }
  return git(['-C', repoPath, 'show', `${ref}:${path}`]);
}

/** The text of a path that is a regular file at a revision. A link, a directory or a submodule reads as no file. */
export async function committedRegularFile(repoPath: string, path: string, ref: string): Promise<string | null> {
  if (!/^100\d{3} blob /.test(await listed(repoPath, path, ref, [], unrecordedRead))) {
    return null;
  }
  return unrecordedRead(['-C', repoPath, 'show', `${ref}:${path}`]);
}

/** The commits that changed a path, newest first, so a reader can find the last version of it that parses. */
export async function committedVersions(repoPath: string, path: string): Promise<string[]> {
  const log = await unrecordedRead(['-C', repoPath, 'log', '--format=%H', '--', path]);
  return log.split('\n').filter((line) => line !== '');
}

/** Which of the paths a revision has as files, with one git read. No call is made for an empty list. */
export async function committedFiles(
  repoPath: string,
  paths: string[],
  ref: string,
  read: GitRead = recorded,
): Promise<Set<string>> {
  if (paths.length === 0) {
    return new Set();
  }
  try {
    const listedFiles = await read(['-C', repoPath, 'ls-tree', '-r', '--name-only', ref, '--', ...paths]);
    return new Set(listedFiles.split('\n').filter((line) => line !== ''));
  } catch (error) {
    throw new SwarmloopError(`Cannot read project environment at ${ref}: ${gitDetail(error)}`);
  }
}
