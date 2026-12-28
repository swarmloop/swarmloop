import { randomUUID } from 'crypto';
import type { TailKeeper } from '../../../core/output/run-logs';
import { sandboxMount } from '../../../sandbox/launch/checks';
import { PROJECT_PIDS } from '../../../sandbox/launch/launch';
import type { SandboxService } from '../../../sandbox/sandbox.service';
import { ServicesFailed } from '../failed';
import type { ComposeProject } from './plan';

const READ_TIMEOUT_MS = 60_000;
const READ_MEMORY = '512m';
/** Compose prints the warning as a log line, which escapes the quotes: `msg="The \"A\" variable is not set."`. */
const UNSET_VARIABLE = /The \\?"([^"\\]+)\\?" variable is not set/g;

export interface ComposeReadDeps {
  sandbox: Pick<SandboxService, 'spawnDocker' | 'withDaemonPaths' | 'run'>;
  /** The service-tools image, which holds docker-compose. */
  image: string;
  /** The sandbox user the container runs as. */
  userId: number;
  /** Keeps the tail of compose's error output: the whole of a long one goes to a run log file. */
  keep: TailKeeper;
}

interface ComposeReadRequest {
  /** The repository tree on the server, mounted read-only at /work. */
  repoPath: string;
  /** The compose file, as a path inside the repository. */
  file: string;
  /** The services to read; compose adds the ones they depend on. */
  names: string[];
}

interface Finished {
  stdout: string;
  stderr: string;
  code: number | null;
}

/**
 * Reads the services of a compose file as compose's own resolved JSON. It runs in a container of the service-tools
 * image with no network, no env and the repository read-only, never in the server process, so the file sees no
 * server file or variable. A variable the file uses that has neither a value nor a default is refused by name.
 */
export async function readCompose(deps: ComposeReadDeps, request: ComposeReadRequest): Promise<ComposeProject> {
  const { file } = request;
  const [mount] = await deps.sandbox.withDaemonPaths([
    { hostPath: request.repoPath, containerPath: '/work', readonly: true },
  ]);
  if (!mount) {
    throw new ServicesFailed(`the compose file ${file} could not be read:\nthe repository could not be mounted`);
  }
  const container = `swarmloop-compose-read-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const done = await run(deps, container, [
    'run',
    '--rm',
    '--name',
    container,
    '--network',
    'none',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--user',
    `${deps.userId}:${deps.userId}`,
    '--pids-limit',
    PROJECT_PIDS,
    '--memory',
    READ_MEMORY,
    '--mount',
    sandboxMount(mount),
    '--workdir',
    '/work',
    deps.image,
    'docker-compose',
    '-f',
    `/work/${file}`,
    'config',
    '--format',
    'json',
    ...request.names,
  ]).catch((error: unknown) => {
    throw new ServicesFailed(
      `the compose file ${file} could not be read:\n${error instanceof Error ? error.message : 'docker failed'}`,
    );
  });
  const unset = [...new Set([...done.stderr.matchAll(UNSET_VARIABLE)].map((match) => match[1] ?? ''))];
  if (unset.length > 0) {
    throw new ServicesFailed(
      `the compose file ${file} uses the variable ${unset.join(', ')}, which has neither a value nor a default`,
    );
  }
  if (done.code !== 0) {
    throw new ServicesFailed(
      `the compose file ${file} could not be read:\n${await deps.keep('compose', done.stderr.trim())}`,
    );
  }
  try {
    return JSON.parse(done.stdout, unescapeDollars) as ComposeProject;
  } catch {
    throw new ServicesFailed(
      `the compose file ${file} could not be read:\ncompose did not print JSON\n${await deps.keep('compose', done.stderr.trim())}`,
    );
  }
}

/** compose prints every `$` of a value as `$$`; the server reads the value as compose does, with one `$`. Keys stay as they are. */
function unescapeDollars(_key: string, value: unknown): unknown {
  return typeof value === 'string' ? value.split('$$').join('$') : value;
}

/**
 * Starts the container and collects its output until it closes. At the limit the docker client is killed and the
 * container is removed, because the kill may not stop it; the call rejects once the removal has settled, whatever
 * its result, and a close after that is ignored, so a stuck read never hangs and never outlives its call.
 */
function run(deps: ComposeReadDeps, container: string, args: string[]): Promise<Finished> {
  return new Promise((resolve, reject) => {
    const child = deps.sandbox.spawnDocker(args);
    let stdout = '';
    let stderr = '';
    let stopped = false;
    const timer = setTimeout(() => {
      stopped = true;
      child.kill();
      const timedOut = new Error(`compose did not end within ${READ_TIMEOUT_MS / 1000} seconds and was stopped`);
      deps.sandbox.run(['rm', '-f', '-v', container]).then(
        () => reject(timedOut),
        () => reject(timedOut),
      );
    }, READ_TIMEOUT_MS);
    child.stdout?.on('data', (chunk: Buffer | string) => (stdout += chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer | string) => (stderr += chunk.toString()));
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (!stopped) {
        resolve({ stdout, stderr, code });
      }
    });
  });
}
