import { execFile } from 'child_process';
import { createReadStream } from 'fs';
import { mkdir, mkdtemp, rename, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import type { Readable } from 'stream';
import { finished } from 'stream/promises';
import { promisify } from 'util';
import { GIT_LIMITS, gitDetail } from '../../git/git';
import { git } from '../../git/worktree-tree';
import { ServicesFailed } from './failed';

const run = promisify(execFile);

/** The tree under test: a repository on the server and the commit its services read their paths at. */
export interface RepositoryAt {
  path: string;
  commit: string;
}

type PathKind = 'folder' | 'file';

/** The git object of a path at a commit; the repository's own root, `.`, is the commit's tree. */
function objectAt(commit: string, path: string): string {
  return path === '.' ? `${commit}^{tree}` : `${commit}:${path}`;
}

/** What `path` is at the commit: a folder (tree) or a file (blob). A path that is neither fails the service's start. */
export async function pathKind(repo: RepositoryAt, service: string, path: string): Promise<PathKind> {
  const refused = (detail: string) =>
    new ServicesFailed(
      `service ${service} did not start:\n${path} is not a file or folder of the repository at ${repo.commit}${detail}`,
      service,
    );
  const type = await git(repo.path, ['cat-file', '-t', objectAt(repo.commit, path)]).catch((error: unknown) => {
    throw refused(`:\n${gitDetail(error)}`);
  });
  if (type.trim() === 'tree') {
    return 'folder';
  }
  if (type.trim() === 'blob') {
    return 'file';
  }
  throw refused('');
}

/** Runs `use` with a temporary folder, and removes the folder after `use` has settled, also when it fails. */
async function inTemporaryFolder<T>(use: (folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'swarmloop-service-path-'));
  try {
    return await use(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Gives `use` a stream of the file, and closes the stream before the folder of the file goes, so a stream `use` left unread cannot fail late. */
async function streamOf<T>(file: string, use: (tar: Readable) => Promise<T>): Promise<T> {
  const stream = createReadStream(file);
  try {
    return await use(stream);
  } finally {
    stream.destroy();
    await finished(stream).catch(() => undefined);
  }
}

/** Gives `use` a tar of the folder at the commit, with the folder's own files at its root. */
export function withFolderTar<T>(
  repo: RepositoryAt,
  path: string,
  use: (tar: Readable) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return inTemporaryFolder(async (folder) => {
    const archive = join(folder, 'a.tar');
    await git(
      repo.path,
      ['archive', '--format=tar', '-o', archive, objectAt(repo.commit, path)],
      undefined,
      GIT_LIMITS.default,
      signal,
    );
    return streamOf(archive, use);
  });
}

/** Gives `use` a tar of one file at the commit, holding only that file, as the entry `entryName` (a path may have folders). */
export function withFileTar<T>(
  repo: RepositoryAt,
  path: string,
  entryName: string,
  use: (tar: Readable) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return inTemporaryFolder(async (folder) => {
    const archive = join(folder, 'a.tar');
    const extracted = join(folder, 'x');
    const renamed = join(folder, 'out');
    const packed = join(folder, 'f.tar');
    await git(
      repo.path,
      ['archive', '--format=tar', '-o', archive, repo.commit, '--', path],
      undefined,
      GIT_LIMITS.default,
      signal,
    );
    await mkdir(extracted);
    await mkdir(renamed);
    await run('tar', ['-xf', archive, '-C', extracted]);
    await mkdir(dirname(join(renamed, entryName)), { recursive: true });
    await rename(join(extracted, path), join(renamed, entryName));
    await run('tar', ['-cf', packed, '-C', renamed, entryName]);
    return streamOf(packed, use);
  });
}
