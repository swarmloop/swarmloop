import { isAbsolute, resolve, sep } from 'path';
import { RUN_LOGS_PATH } from '../../core/output/run-logs';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { BRIEF_FOLDERS, BRIEF_MOUNT, briefFolderPath } from '../../core/files/brief-folders';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { assertInsideWork } from '../mounts/allowed-path';
import type { ProjectLaunch } from './types';

const WORKTREE = /^\/work(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,63})?(?:\/\.git)?$/;
const WORK_MOUNT = /^\/work(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/;
const GIT_METADATA = /^\/swarmloop-git\/git-[A-Za-z0-9]+$/;
const SUBPATH = /^[A-Za-z0-9._/-]+$/;
const AGENT_COMMANDS = new Set(['agent', 'claude', 'codex']);

export function assertProject(project: ProjectLaunch, command: string[], home: string): void {
  const valid =
    /^[A-Za-z0-9][A-Za-z0-9_./:@-]{0,254}$/.test(project.image) &&
    /^swarmloop-cli-[a-z]+-[0-9a-f]{12}$/.test(project.cliVolume) &&
    /^[A-Za-z0-9_./:-]+$/.test(project.path) &&
    (project.shell === undefined ? AGENT_COMMANDS.has(command[0] ?? '') : command.length === 0 && project.shell !== '');
  if (!valid) {
    throw new SwarmloopError('sandbox project image is not allowed');
  }
  for (const cache of project.caches) {
    const path = cache.containerPath;
    if (!path.startsWith('/home/sandbox/') || path.split('/').includes('..') || path.endsWith('/')) {
      throw new SwarmloopError(`cache path ${path} is not allowed`);
    }
    assertStateMount(cache, home);
  }
}

/** A folder of the server's data mounted writable: its place on the daemon is allowed and its mount text is valid. */
export function assertStateMount(mount: SandboxMount, home: string): void {
  assertDaemonPath(mount.daemonPath ?? mount.hostPath, home);
  sandboxMount(mount);
}

/** The empty `/work` folder of a container with no checkout: that exact host path at `/work`, never a prefix. */
function isEmptyWork(mount: SandboxMount, emptyWork: string): boolean {
  return mount.containerPath === '/work' && mount.hostPath === emptyWork;
}

export function assertMount(mount: SandboxMount, home: string, workRoots: string[], emptyWork: string): void {
  const files =
    BRIEF_FOLDERS.some((folder) => briefFolderPath(folder) === mount.containerPath) && mount.readonly === true;
  if (!files && !WORKTREE.test(mount.containerPath) && !GIT_METADATA.test(mount.containerPath)) {
    throw new SwarmloopError('sandbox mount is not allowed');
  }
  if ((mount.containerPath.endsWith('/.git') || GIT_METADATA.test(mount.containerPath)) && !mount.readonly) {
    throw new SwarmloopError('sandbox git metadata must be read-only');
  }
  if (mount.containerPath === RUN_LOGS_PATH && !mount.readonly) {
    throw new SwarmloopError('sandbox mount is not allowed');
  }
  assertDaemonPath(mount.hostPath, home);
  if (
    !(mount.volume && mount.volumeSubpath === undefined) &&
    WORK_MOUNT.test(mount.containerPath) &&
    mount.containerPath !== BRIEF_MOUNT &&
    mount.containerPath !== RUN_LOGS_PATH &&
    !isEmptyWork(mount, emptyWork)
  ) {
    try {
      assertInsideWork(mount.hostPath, workRoots);
    } catch {
      throw new SwarmloopError('sandbox mount is not allowed');
    }
  }
  if (mount.daemonPath !== undefined) {
    assertDaemonPath(mount.daemonPath, home);
  }
  sandboxMount(mount);
}

/** The run folder that a project container gets as /tmp: writable, from a place the server owns. */
export function assertTmp(mount: SandboxMount, home: string, workRoots: string[]): void {
  if (mount.containerPath !== '/tmp' || mount.readonly === true) {
    throw new SwarmloopError('sandbox /tmp is not allowed');
  }
  assertDaemonPath(mount.hostPath, home);
  if (mount.daemonPath !== undefined) {
    assertDaemonPath(mount.daemonPath, home);
  }
  try {
    assertInsideWork(mount.hostPath, workRoots);
  } catch {
    throw new SwarmloopError('sandbox /tmp is not allowed');
  }
  sandboxMount(mount);
}

export function sandboxMount(mount: SandboxMount): string {
  const access = mount.readonly ? 'true' : 'false';
  if (mount.volume) {
    if (mount.daemonPath !== undefined || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(mount.volume)) {
      throw new SwarmloopError('sandbox mount is not allowed');
    }
    const subpath = mount.volumeSubpath ?? '';
    if (subpath !== '' && (!SUBPATH.test(subpath) || isAbsolute(subpath) || subpath.split('/').includes('..'))) {
      throw new SwarmloopError('sandbox mount is not allowed');
    }
    const sub = subpath === '' ? '' : `,volume-subpath=${subpath}`;
    return `type=volume,src=${mount.volume}${sub},dst=${mount.containerPath},readonly=${access}`;
  }
  return `type=bind,src=${mount.daemonPath ?? mount.hostPath},dst=${mount.containerPath},readonly=${access}`;
}

export function assertDaemonPath(path: string, home: string): void {
  if (!isAbsolute(path)) {
    throw new SwarmloopError('sandbox mount is not allowed');
  }
  const host = resolve(path);
  const root = resolve(home);
  const ssh = resolve(home, '.ssh');
  if (host === root || host === ssh || host.startsWith(`${ssh}${sep}`) || root.startsWith(`${host}${sep}`)) {
    throw new SwarmloopError('sandbox mount is not allowed');
  }
  if (host.endsWith(`${sep}docker.sock`) || host.endsWith(`${sep}.env`)) {
    throw new SwarmloopError('sandbox mount is not allowed');
  }
}
