import { execFile } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { rawEnv } from '../../config/env/process-env';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { checkoutRoots, withSafeDirectory } from '../../git/git';

const GIT_OUTPUT_CAP = 64_000_000;

/** The folder of a run's agent state that holds the Git metadata of its containers. */
export function gitMetadataDir(runState: string): string {
  return join(runState, 'git-metadata');
}

/**
 * The Git metadata of every mount that is a checkout: the mounts to add to the container, and the folders written for
 * them, which are the only paths to remove. A mount that fails removes the folders already written.
 */
export async function projectGitMounts(
  mounts: readonly SandboxMount[],
  folder: string,
): Promise<{ mounts: SandboxMount[]; owned: string[] }> {
  const made: SandboxMount[] = [];
  const owned: string[] = [];
  try {
    mkdirSync(folder, { recursive: true });
    for (const mount of mounts) {
      const metadata = await projectGitMount(mount, folder);
      made.push(...metadata);
      if (metadata[0]) {
        owned.push(metadata[0].hostPath);
      }
    }
  } catch (error) {
    owned.forEach((path) => rmSync(path, { recursive: true, force: true }));
    throw error;
  }
  return { mounts: made, owned };
}

/**
 * Portable, read-only Git metadata of a checkout. A worktree's .git file points outside the sandbox. The container gets
 * its own few files (HEAD, refs, index, config) and reads the checkout's object store, mounted over `objects/`. The
 * first mount returned is the folder written here; the rest are not owned by it.
 */
export async function projectGitMount(mount: SandboxMount, directory: string): Promise<SandboxMount[]> {
  if (!existsSync(join(mount.hostPath, '.git'))) {
    return [];
  }
  const folder = mkdtempSync(join(directory, 'git-'));
  try {
    const [head = '', objects = ''] = (
      await runGit([
        '-C',
        mount.hostPath,
        'rev-parse',
        '--path-format=absolute',
        '--git-path',
        'HEAD',
        '--git-path',
        'objects',
      ])
    ).split('\n');
    writeFileSync(join(folder, 'HEAD'), readFileSync(head));
    const refs = await runGit(['-C', mount.hostPath, 'for-each-ref', '--format=%(objectname) %(refname)']);
    writeFileSync(join(folder, 'packed-refs'), refs);
    mkdirSync(join(folder, 'refs'));
    mkdirSync(join(folder, 'objects'));
    // Do not pass remotes, credentials, hooks or host-specific config into the sandbox.
    writeFileSync(join(folder, 'config'), '[core]\nrepositoryformatversion = 0\nbare = false\nhooksPath = /dev/null\n');
    await runGit(['-C', mount.hostPath, 'read-tree', 'HEAD'], { ...rawEnv(), GIT_INDEX_FILE: join(folder, 'index') });
    chmodSync(folder, 0o755);
    const target = `${mount.containerPath}/.git`;
    if (statSync(join(mount.hostPath, '.git')).isDirectory()) {
      return [
        { hostPath: folder, containerPath: target, readonly: true },
        { hostPath: objects, containerPath: `${target}/objects`, readonly: true },
      ];
    }
    // Docker cannot mount a directory over a linked worktree's .git file.
    const containerPath = `/swarmloop-git/${basename(folder)}`;
    const pointer = join(folder, 'worktree-link');
    writeFileSync(pointer, `gitdir: ${containerPath}\n`);
    return [
      { hostPath: folder, containerPath, readonly: true },
      { hostPath: objects, containerPath: `${containerPath}/objects`, readonly: true },
      { hostPath: pointer, containerPath: target, readonly: true },
    ];
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

function runGit(args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      withSafeDirectory(args, checkoutRoots()),
      { encoding: 'utf8', maxBuffer: GIT_OUTPUT_CAP, ...(env ? { env } : {}) },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message).trim()));
          return;
        }
        resolve(stdout);
      },
    );
  });
}
