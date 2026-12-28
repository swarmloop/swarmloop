import type { ChildProcess } from 'child_process';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const RESTART_TIMEOUT_MS = 120_000;
/** What `timeout` answers for a command it cut off. */
const TIMED_OUT_EXIT_CODE = 124;

export interface ServiceExecDeps {
  /** Starts `docker <args>` with stdin piped (SandboxService.spawnDocker pipes it because the args hold -i). */
  spawn: (args: string[]) => ChildProcess;
  /** Runs one docker command and resolves with its output (SandboxService.run). */
  docker: (args: string[], timeoutMs?: number) => Promise<string>;
}

export interface ExecCommand {
  service: string;
  container: string;
  args: string[];
  input?: string;
  env?: Record<string, string>;
  timeoutMs: number;
  /** Aborted when the owner closes: the command is killed and its service is not restarted. */
  signal?: AbortSignal;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  /** Set when the time ran out: says so, and that the service was restarted. */
  message?: string;
}

/** One stream of a command: the first 16 MiB, and a count of what came after. */
class CappedOutput {
  private readonly chunks: Buffer[] = [];
  private kept = 0;
  private left = 0;

  constructor(private readonly stream: string) {}

  push(chunk: Buffer): void {
    const take = Math.min(chunk.length, MAX_OUTPUT_BYTES - this.kept);
    // Past the cap a chunk is only counted: keeping a view of it would keep the whole chunk in memory.
    if (take > 0) {
      this.chunks.push(chunk.subarray(0, take));
      this.kept += take;
    }
    this.left += chunk.length - take;
  }

  text(): string {
    const text = Buffer.concat(this.chunks).toString('utf8');
    if (this.left === 0) {
      return text;
    }
    const note = `[swarmloop: ${this.left} more bytes of ${this.stream} left out]`;
    return text.endsWith('\n') || text === '' ? `${text}${note}` : `${text}\n${note}`;
  }
}

/** Runs a command in a service's container with `docker exec`, and restarts the service. Never through a shell. */
export class ServiceExec {
  constructor(private readonly deps: ServiceExecDeps) {}

  async run(command: ExecCommand): Promise<ExecResult> {
    const child = this.start(command);
    const stdout = new CappedOutput('stdout');
    const stderr = new CappedOutput('stderr');
    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));
    const closed = new Promise<number | null>((resolve, reject) => {
      child.once('error', (error: Error) =>
        reject(new SwarmloopError(`docker exec could not start: ${error.message}`)),
      );
      child.once('close', (code: number | null) => resolve(code));
    });
    // The input is written and ended at once, so the command sees EOF; a command that stops reading is no error.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(command.input ?? '');
    let timedOut = false;
    const kill = () => child.kill('SIGKILL');
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, command.timeoutMs);
    command.signal?.addEventListener('abort', kill, { once: true });
    if (command.signal?.aborted) {
      kill();
    }
    let code: number | null;
    try {
      code = await closed;
    } finally {
      clearTimeout(timer);
      command.signal?.removeEventListener('abort', kill);
    }
    if (!timedOut) {
      return { stdout: stdout.text(), stderr: stderr.text(), exitCode: code ?? 1, timedOut: false };
    }
    const limit = `the command ran out of its ${command.timeoutMs / 1000} s limit`;
    try {
      await this.deps.docker(['restart', command.container], RESTART_TIMEOUT_MS);
    } catch (error) {
      throw new SwarmloopError(`${limit}; restarting service ${command.service} failed: ${reason(error)}`);
    }
    return {
      stdout: stdout.text(),
      stderr: stderr.text(),
      exitCode: TIMED_OUT_EXIT_CODE,
      timedOut: true,
      message: `${limit}; service ${command.service} was restarted`,
    };
  }

  async restart(service: string, container: string): Promise<void> {
    try {
      await this.deps.docker(['restart', container], RESTART_TIMEOUT_MS);
    } catch (error) {
      throw new SwarmloopError(`docker restart of service ${service} failed: ${reason(error)}`);
    }
  }

  private start(command: ExecCommand): ChildProcess {
    const env = Object.entries(command.env ?? {}).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
    try {
      return this.deps.spawn(['exec', '-i', ...env, command.container, ...command.args]);
    } catch (error) {
      throw new SwarmloopError(`docker exec could not start: ${reason(error)}`);
    }
  }
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
