import { untilSignal } from '../../core/errors/halted-runs';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { barrier } from '../../core/runtime/barrier';
import type { SandboxChild } from '../containers/docker-child';
import { hostName, isLocalHost, sandboxNetworkName } from './hosts';
import { prepareStateDir } from './launch';
import type { SandboxLaunch } from './types';

/** The docker calls a container's start makes: the mounts, the network and the stale container of its name, and its child. */
interface StartDocker {
  withDaemonPaths(mounts: SandboxMount[]): Promise<SandboxMount[]>;
  prepareMounts(mounts: SandboxMount[], uid: number): Promise<number>;
  ensureNetwork(name: string, internal: boolean): Promise<void>;
  remove(name: string): Promise<void>;
  spawnDocker(args: string[], options?: { stdin?: boolean; signal?: AbortSignal }): SandboxChild;
}

/**
 * Resolves the docker side of a launch: its mounts, temp folder and state folder as docker sees them, with the state
 * folder ready. Each docker wait is ended by the signal's halt.
 */
export async function resolveLaunch(
  docker: StartDocker,
  launch: Omit<SandboxLaunch, 'workRoots' | 'emptyWork'>,
  signal: AbortSignal | undefined,
): Promise<Omit<SandboxLaunch, 'workRoots' | 'emptyWork'>> {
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
  return { ...launch, mounts, ...(tmp ? { tmp } : {}), ...(stateMount ? { stateMount } : {}) };
}

/**
 * Starts the container of `args`, the arguments its launch gives. Each docker wait is ended by the signal's halt, and the
 * child's error listener is attached before the barrier, so a halt that kills the child reaches `onError` and never an
 * unhandled 'error'.
 */
export async function startContainer(
  docker: StartDocker,
  launch: Pick<SandboxLaunch, 'allowHosts' | 'egress'>,
  args: string[],
  signal: AbortSignal | undefined,
  onError: () => void,
): Promise<SandboxChild> {
  const network = launch.egress ? null : sandboxNetworkName(launch.allowHosts);
  if (network) {
    await untilSignal(
      docker.ensureNetwork(
        network,
        launch.allowHosts.every((entry) => isLocalHost(hostName(entry))),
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
