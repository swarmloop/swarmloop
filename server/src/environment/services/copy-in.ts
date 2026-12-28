import { posix } from 'path';
import { feedTar, TarFeedTimeout } from '../../sandbox/images/tar-feed';
import type { SandboxService } from '../../sandbox/sandbox.service';
import { ServicesFailed } from './failed';
import { withFileTar, type RepositoryAt } from './repository-paths';

/** A copy of one file is small: a `docker cp` that has not ended by then is stopped. */
const COPY_TIMEOUT_MS = 60_000;

/** A single file of the repository, copied into a service at the path it has there. */
export interface FileMount {
  path: string;
  target: string;
}

/**
 * Copies each single file of a service into its created container, before it starts: `docker cp -` of a tar of that
 * one file, taken from the commit under test, whose entry is the file's full path in the service, unpacked at `/`, so
 * folders the image does not have (such as `/run/secrets`) are made by the unpacking. No host path is used and the
 * image is not changed. A copy that does not end in time, or is halted, is stopped and fails the service.
 */
export async function copyFilesIn(
  sandbox: Pick<SandboxService, 'spawnDocker'>,
  repo: RepositoryAt,
  service: string,
  container: string,
  files: FileMount[],
  signal?: AbortSignal,
): Promise<void> {
  for (const file of files) {
    const failure = await withFileTar(
      repo,
      file.path,
      posix.relative('/', file.target),
      async (tar) => {
        const child = sandbox.spawnDocker(['cp', '-', `${container}:/`], { stdin: true });
        child.stdout?.resume();
        const fed = await feedTar(child, tar, COPY_TIMEOUT_MS, () => Promise.resolve(), signal);
        if (fed.code !== 0) {
          return `docker cp ended with exit code ${fed.code ?? 'none'}:\n${fed.stderr.trim()}`;
        }
        return fed.pipeError?.message ?? null;
      },
      signal,
    ).catch((error: unknown) =>
      error instanceof TarFeedTimeout
        ? `docker cp did not end within ${COPY_TIMEOUT_MS / 1000} s and was stopped`
        : error instanceof Error
          ? error.message
          : String(error),
    );
    if (failure !== null) {
      throw new ServicesFailed(
        `service ${service} did not start:\ncopying ${file.path} to ${file.target} failed: ${failure}`,
      );
    }
  }
}
