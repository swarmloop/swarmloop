import { spawn, type ChildProcess } from 'child_process';

export interface SandboxChild extends ChildProcess {
  containerName: string;
  /** The memory cap the container started with. Unset for a container that did not go through `spawn`. */
  memoryCapBytes?: number;
}

/**
 * Kills a docker child when its signal aborts and ends it with the signal's reason. An aborted signal does so in a
 * microtask, so the caller's listeners are attached first. The abort listener goes when the child closes.
 */
function endOnHalt(child: ChildProcess, signal: AbortSignal): void {
  const onAbort = (): void => {
    child.kill();
    child.emit('error', signal.reason);
  };
  if (signal.aborted) queueMicrotask(onAbort);
  else signal.addEventListener('abort', onAbort, { once: true });
  child.once('close', () => signal.removeEventListener('abort', onAbort));
}

/**
 * Starts a docker command that streams its output. The caller builds and checks the args.
 * Stdin is a pipe for a launch with `-i` before `--name`, and for a command the caller asks it for (`docker cp -`).
 * With a signal, an abort kills the child and ends it with the signal's reason.
 */
export function spawnDockerChild(
  args: string[],
  options: { stdin?: boolean; signal?: AbortSignal } = {},
): SandboxChild {
  const interactive = options.stdin === true || args.slice(0, args.indexOf('--name')).includes('-i');
  const stdin = interactive ? 'pipe' : 'ignore';
  const child = spawn('docker', args, { stdio: [stdin, 'pipe', 'pipe'] }) as SandboxChild;
  child.containerName = args[args.indexOf('--name') + 1] ?? '';
  if (options.signal) endOnHalt(child, options.signal);
  return child;
}
