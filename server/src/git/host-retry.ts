import type { Clock } from '../core/clock';
import { nextTryAt } from '../contract/states/waits';
import {
  FetchFailed,
  GitCommandFailed,
  HostUnavailable,
  isHostOutage,
  SwarmloopError,
} from '../core/errors/swarmloop-error';
import { HOST_RETRY_MS, withHostRetries, type HostRetryTiming } from '../integrations/http';
import { redact } from '../config/env/redact';
import { gitDetail } from './git';
import { haltSignal } from '../core/runtime/halt-scope';

/** git's exit status when it ended without a command's own answer: no connection, a dropped TLS handshake, no repository. */
const GIT_FATAL = 128;

/** The caller's one light read of the repository through the code host's API. */
export type RepositoryRead = () => Promise<unknown>;

function errorText(error: unknown): string {
  return error instanceof SwarmloopError ? error.message : gitDetail(error);
}

/** git ended without the host's answer: a fatal exit or a kill at the time limit. Exit 1 is an answer, such as a refused push. */
function withoutAnswer(error: unknown): boolean {
  if (error instanceof GitCommandFailed) {
    return error.exitCode === GIT_FATAL || error.timedOut;
  }
  const { code, killed } = (error ?? {}) as { code?: unknown; killed?: unknown };
  return code === GIT_FATAL || killed === true;
}

/** The HTTP status of the answer a failed read got, or null when it got none. */
function statusOf(error: unknown): number | null {
  return error instanceof FetchFailed ? error.status : null;
}

/** The host name of a remote, never its credentials. */
function hostOf(remote: string | null): string {
  if (!remote) {
    return 'origin';
  }
  try {
    return new URL(remote).hostname || 'origin';
  } catch {
    return /@([^:/]+)[:/]/.exec(remote)?.[1] ?? 'origin';
  }
}

/**
 * The one retry policy of git commands that reach a host: the policy of `http.ts`, whatever git's text, whenever git
 * ended without the host's answer. When the tries are used up, the caller's light read of the repository decides: the
 * API refuses access (401, 403) or has no such repository (404), or the read fails before reaching the host (a missing
 * token or code host), and the step fails with that reason; anything else is the code host wait with its next try. An
 * answer of git itself is rethrown at once. With no read there is no code host behind the remote (a path on disk), so
 * a failure is final.
 */
export async function withGitHostRetries<T>(
  remote: string | null,
  clock: Clock,
  run: () => Promise<T>,
  read: RepositoryRead | null,
  secret?: string,
  timing?: HostRetryTiming,
): Promise<T> {
  if (!read) {
    return run();
  }
  try {
    return await withHostRetries(run, withoutAnswer, timing);
  } catch (error) {
    if (!withoutAnswer(error)) {
      throw error;
    }
    await refusalOf(remote, read);
    // The read may have been cut by the halt: the halt ends the step, never as a host outage.
    haltSignal()?.throwIfAborted();
    const detail = redact(errorText(error), { secret: secret?.trim() }).split('\n')[0].slice(0, 200);
    throw new HostUnavailable(hostOf(remote), detail, nextTryAt(clock.now(), HOST_RETRY_MS));
  }
}

/**
 * Throws the host's own reason when its API refuses the token or has no such repository, or when the read failed before
 * it reached the host (a missing token or code host): a wait would never end. Returns when the host answered otherwise
 * or did not answer.
 */
async function refusalOf(remote: string | null, read: RepositoryRead): Promise<void> {
  try {
    await read();
  } catch (error) {
    if (error instanceof SwarmloopError && !(error instanceof FetchFailed) && !isHostOutage(error)) {
      throw error;
    }
    const status = statusOf(error);
    if (status === 401 || status === 403) {
      throw error;
    }
    if (status === 404) {
      throw new SwarmloopError(`${hostOf(remote)} has no such repository (HTTP 404)`);
    }
  }
}
