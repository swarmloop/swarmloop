import { randomUUID } from 'crypto';
import type { Logger } from '@nestjs/common';
import { sandboxMount } from '../../sandbox/launch/checks';
import { PROJECT_PIDS } from '../../sandbox/launch/launch';
import type { SandboxService } from '../../sandbox/sandbox.service';
import { ServicesFailed } from './failed';
import type { ComposeProject } from './compose-plan';

const READ_TIMEOUT_MS = 60_000;
const READ_MEMORY = '512m';
const STDERR_TAIL_CHARS = 2000;
/** Compose prints the warning as a log line, which escapes the quotes: `msg="The \"A\" variable is not set."`. */
const UNSET_VARIABLE = /The \\?"([^"\\]+)\\?" variable is not set/g;

export interface ComposeReadDeps {
  sandbox: Pick<SandboxService, 'spawnDocker' | 'withDaemonPaths' | 'run'>;
  /** The service-tools image, which holds docker-compose. */
  image: string;
  /** The sandbox user the container runs as. */
  userId: number;
  logger: Pick<Logger, 'warn'>;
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
    throw new ServicesFailed(`the compose file ${file} could not be read:\n${tail(deps, done.stderr)}`);
  }
  try {
    return JSON.parse(done.stdout) as ComposeProject;
  } catch {
    throw new ServicesFailed(
      `the compose file ${file} could not be read:\ncompose did not print JSON\n${tail(deps, done.stderr)}`,
    );
  }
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
      deps.sandbox.run(['rm', '-f', container]).then(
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

/** The last of compose's error output, with a note of what is left out and where the whole is. */
function tail(deps: ComposeReadDeps, stderr: string): string {
  const text = stderr.trim();
  const kept = text.slice(-STDERR_TAIL_CHARS);
  const cut = text.length - kept.length;
  if (cut === 0) {
    return kept;
  }
  deps.logger.warn(`compose's error output, whole:\n${text}`);
  return `${kept}\n[${cut} characters of compose's error output left out; the whole is in the server log]`;
}
