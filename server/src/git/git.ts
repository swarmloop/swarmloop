import { execFile } from 'child_process';
import { realpathSync } from 'fs';
import { basename, isAbsolute, join, resolve, sep } from 'path';
import { rawEnv } from '../config/env/process-env';
import { startCommandSpan } from '../core/output/step-event-scope';
import { SwarmloopError } from '../core/errors/swarmloop-error';
import { haltReason } from '../core/errors/halted-runs';
import { haltSignal } from '../core/runtime/halt-scope';
import { subcommand } from '../contract/documents/git-reads';
import { pushRejectionOfAnyHost } from '../integrations/code-host/rules';
import { safeUrl } from '../integrations/http';

/** What a git call may take. Calls made between steps pass one of these; a call that passes nothing keeps `DEFAULT`. */
export const GIT_LIMITS = {
  default: 600_000,
  fetch: 180_000,
  worktree: 300_000,
  snapshot: 120_000,
  status: 60_000,
  query: 30_000,
} as const;

interface GitOptions {
  timeoutMs?: number;
  /** The exit codes that are an answer of this call, not a failure: the command span records them as such. */
  answers?: number[];
}

export function git(args: string[], env?: NodeJS.ProcessEnv, options?: GitOptions): Promise<string> {
  return gitText(args, env, undefined, options).then((stdout) => stdout.trim());
}

export function gitRaw(args: string[], env?: NodeJS.ProcessEnv, input?: string, options?: GitOptions): Promise<string> {
  return gitText(args, env, input, options);
}

const GIT_OUTPUT_CAP = 64_000_000;

/** An async git call for walks over a checkout. It records no command span, so the transcript gains no command. */
export function gitUnrecorded(args: string[], input?: string): Promise<string> {
  return new Promise((done, fail) => {
    const child = execFile(
      'git',
      withSafeDirectory(args, checkoutRoots()),
      {
        encoding: 'utf8',
        maxBuffer: GIT_OUTPUT_CAP,
      },
      (error, stdout) => {
        if (error) {
          // Keep the exit code and the other fields of the error: callers read `code`.
          fail(Object.assign(new Error(error.message), error));
          return;
        }
        done(stdout);
      },
    );
    if (input !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(input);
    }
  });
}

/** The subcommands that reach a host. Only these take a halt: local git and cleanup run to the end. */
const NETWORK_SUBCOMMANDS = new Set(['clone', 'fetch', 'push', 'ls-remote']);

function gitText(args: string[], extra?: NodeJS.ProcessEnv, input?: string, options: GitOptions = {}): Promise<string> {
  const timeout = options.timeoutMs ?? GIT_LIMITS.default;
  const command = withSafeDirectory(args, checkoutRoots());
  const env = extra ? { ...rawEnv(), ...extra } : undefined;
  const directory = directoryArg(args);
  const halt = NETWORK_SUBCOMMANDS.has(subcommand(args).name) ? haltSignal() : undefined;
  const finish = startCommandSpan({
    actor: 'server',
    repo: directory ? basename(directory) : '',
    cwd: directory ? resolve(directory) : process.cwd(),
    executable: 'git',
    args,
    ...(options.answers ? { answers: options.answers } : {}),
  });
  return new Promise((done, fail) => {
    const child = execFile(
      'git',
      command,
      {
        encoding: 'utf8',
        timeout,
        maxBuffer: GIT_OUTPUT_CAP,
        env,
        signal: halt,
        ...(input === undefined ? {} : { stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'] }),
      },
      (error: unknown, stdout, stderr) => {
        if (error && halt?.aborted) {
          finish({ exitCode: null, cancelled: true, output: `${stdout}${stderr}` });
          fail(haltReason(halt));
          return;
        }
        const outcome = commandOutcome(error);
        finish({ ...outcome, output: `${stdout}${stderr}` });
        if (error) {
          const message =
            typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string'
              ? error.message
              : 'Git command failed';
          const failure = error instanceof Error ? error : new Error(message);
          if (outcome.timedOut) {
            failure.message = `${commandName(args)} timed out after ${timeout / 1000} s`;
          }
          if (typeof error === 'object' && error !== null && 'code' in error) {
            (failure as { code?: unknown }).code = error.code;
          }
          if (typeof stdout === 'string' && stdout.length > 0) {
            Object.assign(failure, { stdout });
          }
          if (typeof stderr === 'string' && stderr.length > 0) {
            Object.assign(failure, { stderr });
          }
          fail(failure);
          return;
        }
        done(stdout);
      },
    );
    if (input !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(input);
    }
  });
}

/** `git fetch`, `git worktree add`: the command a failure names, without the directory and the arguments. */
function commandName(args: string[]): string {
  const at = args.indexOf('-C');
  const words = (at >= 0 ? [...args.slice(0, at), ...args.slice(at + 2)] : args).filter(
    (word) => !word.startsWith('-'),
  );
  return ['git', ...words.slice(0, words[0] === 'worktree' ? 2 : 1)].join(' ');
}

/** How a git process ended. The timeout is the only thing that kills it on purpose, so another signal is a cancel. */
function commandOutcome(error: unknown): {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  cancelled: boolean;
} {
  if (!error) {
    return { exitCode: 0, signal: null, timedOut: false, cancelled: false };
  }
  const { code, signal, killed } = error as { code?: unknown; signal?: unknown; killed?: unknown };
  const signalName = typeof signal === 'string' ? signal : null;
  return {
    exitCode: typeof code === 'number' ? code : null,
    signal: signalName,
    timedOut: killed === true,
    cancelled: signalName !== null && killed !== true,
  };
}

export function gitMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 1;
}

/**
 * Trust this checkout only. A root process otherwise refuses a developer-owned .git. The checkout is the `-C` argument.
 */
export function withSafeDirectory(args: string[], roots: readonly string[]): string[] {
  const directory = directoryArg(args);
  if (!directory) {
    return args;
  }
  const canonical = canonicalPath(directory);
  if (!canonical || !roots.some((root) => contains(root, canonical))) {
    return args;
  }
  return ['-c', `safe.directory=${canonical}`, ...args];
}

export function checkoutRoots(): string[] {
  const env = rawEnv();
  const worktrees = env.SWARMLOOP_ROOT ? join(env.SWARMLOOP_ROOT, 'worktrees') : '';
  return [env.CHECKOUTS_ROOT ?? '', worktrees].filter((root) => isAbsolute(root));
}

function directoryArg(args: string[]): string | null {
  const index = args.indexOf('-C');
  const value = index >= 0 ? args[index + 1] : undefined;
  return value && value.length > 0 ? value : null;
}

function canonicalPath(directory: string): string | null {
  try {
    return realpathSync(isAbsolute(directory) ? directory : resolve(directory));
  } catch {
    return null;
  }
}

function contains(root: string, directory: string): boolean {
  const canonical = canonicalPath(root);
  if (!canonical) {
    return false;
  }
  const prefix = canonical.endsWith(sep) ? canonical : `${canonical}${sep}`;
  return directory === canonical || directory.startsWith(prefix);
}

/** Full git stderr, or one preferred line when git left stderr empty. */
export function gitStderr(error: unknown): string {
  const record = error && typeof error === 'object' ? (error as { stderr?: unknown }) : {};
  const stderr = (typeof record.stderr === 'string' ? record.stderr : '').trim();
  return stderr || gitDetail(error);
}

export function gitDetail(error: unknown): string {
  const record =
    error && typeof error === 'object' ? (error as { stderr?: unknown; stdout?: unknown; message?: unknown }) : {};
  const stderr = typeof record.stderr === 'string' ? record.stderr : '';
  const stdout = typeof record.stdout === 'string' ? record.stdout : '';
  const message = typeof record.message === 'string' ? record.message : '';
  const lines = `${stderr}\n${stdout}\n${message}`
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('Command failed:'));
  const timedOut = lines.find((line) => line.includes(' timed out after '));
  if (timedOut) {
    return timedOut.slice(0, 400);
  }
  const remote = pushRejectionOfAnyHost(lines);
  const fatal = lines.find(
    (line) => (line.startsWith('fatal:') || line.startsWith('error:')) && !line.includes('failed to push some refs'),
  );
  const generic = lines.find((line) => line.startsWith('fatal:') || line.startsWith('error:'));
  return (remote ?? fatal ?? generic ?? lines[0] ?? 'git failed').slice(0, 400);
}

export async function authorArgs(cwd: string): Promise<string[]> {
  try {
    const email = (
      await git(['-C', cwd, 'config', '--local', '--get', 'user.email'], undefined, { answers: [1] })
    ).trim();
    if (email) {
      return [];
    }
  } catch {
    // Fall through to the environment author used by commit.
  }
  const env = rawEnv();
  const name = env.GIT_AUTHOR_NAME?.trim() ?? '';
  const email = env.GIT_AUTHOR_EMAIL?.trim() ?? '';
  if (!name || !email) {
    return [];
  }
  return ['-c', `user.name=${name}`, '-c', `user.email=${email}`];
}

/** The name and email a commit carries. */
export interface CommitAuthor {
  name: string;
  email: string;
}

/** What a commit call takes: `args` before `commit`, and `env` for the git call. */
export interface CommitIdentity {
  args: string[];
  env?: NodeJS.ProcessEnv;
}

/** A person is author and committer through the environment of the call; without one the identity is today's. */
export async function commitIdentity(cwd: string, author?: CommitAuthor | null): Promise<CommitIdentity> {
  if (!author) {
    return { args: await authorArgs(cwd) };
  }
  return {
    args: [],
    env: {
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_COMMITTER_NAME: author.name,
      GIT_COMMITTER_EMAIL: author.email,
    },
  };
}

export async function originUrl(cwd: string, repo: string, failure: string): Promise<string | null> {
  try {
    const url = (
      await git(['-C', cwd, 'remote', 'get-url', 'origin'], undefined, { timeoutMs: GIT_LIMITS.query })
    ).trim();
    return url || null;
  } catch (error) {
    if (gitDetail(error).includes('No such remote')) {
      return null;
    }
    throw new SwarmloopError(`${repo} ${failure}: ${gitDetail(error)}`);
  }
}

/** The address of a stored origin with no credential in it; text that is not a URL (a path, `git@host:path`) holds none and stays as it is. */
export function addressOf(origin: string | null): string | null {
  if (!origin) return null;
  return URL.canParse(origin) ? safeUrl(origin) : origin;
}
