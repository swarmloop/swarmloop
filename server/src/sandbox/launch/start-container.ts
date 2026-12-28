import { splitList } from '../../config/env/env';
import { rawEnv } from '../../config/env/process-env';
import { resolveRepoRoot } from '../../config/env/repo-root';
import { barrier } from '../../core/runtime/barrier';
import { untilSignal } from '../../core/errors/halted-runs';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { SandboxChild } from '../containers/docker-child';
import { workRootsAt } from '../mounts/allowed-path';
import { emptyWorkPath } from '../mounts/empty-work-mount';
import { hostName, isLocalHost, sandboxNetworkName } from './hosts';
import { prepareStateDir, sandboxArgs } from './launch';
import type { SandboxLaunch } from './types';

/** The docker calls a container's start makes before its own child: the mounts, the network and the stale container of its name. */
interface StartDocker {
  withDaemonPaths(mounts: SandboxMount[]): Promise<SandboxMount[]>;
  prepareMounts(mounts: SandboxMount[], uid: number): Promise<number>;
  ensureNetwork(name: string, internal: boolean): Promise<void>;
  remove(name: string): Promise<void>;
  spawnDocker(args: string[], options?: { stdin?: boolean; signal?: AbortSignal }): SandboxChild;
}

/**
 * Starts the container of a launch. Each docker wait is ended by the signal's halt, and the child's error listener is
 * attached before the first wait, so a halt that kills the child during a wait reaches `onError` and never an unhandled 'error'.
 */
export async function startContainer(
  docker: StartDocker,
  launch: Omit<SandboxLaunch, 'workRoots' | 'emptyWork'>,
  signal: AbortSignal | undefined,
  onError: () => void,
): Promise<SandboxChild> {
  const mounts = await untilSignal(docker.withDaemonPaths(launch.mounts), signal);
  const tmp = launch.tmp ? (await untilSignal(docker.withDaemonPaths([launch.tmp]), signal))[0] : undefined;
  await untilSignal(docker.prepareMounts(mounts, launch.userId), signal);
  if (launch.statePath) {
    prepareStateDir(launch.statePath, launch.userId);
  }
  const [stateMount] = launch.statePath
    ? await untilSignal(
        docker.withDaemonPaths([{ hostPath: launch.statePath, containerPath: '/home/sandbox', readonly: false }]),
        signal,
      )
    : [];
  const env = rawEnv();
  const root = resolveRepoRoot(env.SWARMLOOP_ROOT, __dirname);
  const workRoots = workRootsAt(root, env.CHECKOUTS_ROOT, splitList(env.SWARMLOOP_REPOS));
  const full: SandboxLaunch = {
    ...launch,
    mounts,
    ...(tmp ? { tmp } : {}),
    workRoots,
    emptyWork: emptyWorkPath(root),
    ...(stateMount ? { stateMount } : {}),
  };
  const args = sandboxArgs(full);
  const network = full.egress ? null : sandboxNetworkName(full.allowHosts);
  if (network) {
    await untilSignal(
      docker.ensureNetwork(
        network,
        full.allowHosts.every((entry) => isLocalHost(hostName(entry))),
      ),
      signal,
    );
  }
  const name = args[args.indexOf('--name') + 1] ?? '';
  await untilSignal(docker.remove(name), signal);
  signal?.throwIfAborted();
  const child = docker.spawnDocker(args, { signal });
  child.once('error', onError);
  await barrier('after-container-create');
  return child;
}
