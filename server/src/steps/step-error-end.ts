import type { SwarmloopEnv } from '../config/env/env';
import type { Clock } from '../core/clock';
import { ERROR_CODES, IMAGE_ERROR_CODES } from '../contract/reasons/error-codes';
import { REASON } from '../contract/states/run-state';
import type { StateReason } from '../contract/states/run-state';
import { stoppedWords } from '../contract/states/state-words';
import { nextTryAt, outsideWaitOf } from '../contract/states/waits';
import {
  GitAuthError,
  GitAuthorRefused,
  GitRulesError,
  isHostOutage,
  NoReplyAddressUnread,
  SwarmloopError,
} from '../core/errors/swarmloop-error';
import { ChecksStopped } from '../environment/checks/check-pool';
import { EnvironmentDoesNotBuild } from '../environment/project/preparation';
import { ContainerDropped } from '../sandbox/containers/container-gate';
import { RendererUnavailable } from '../sandbox/render/renderer-unavailable';
import { StepStopped } from '../agent/run/step-stopped';

/** How a step that threw ends: stopped, waiting or failed with a code, as the error says. */
interface ErrorEnd {
  outcome: 'stopped' | 'failed' | 'waiting';
  exitCode: number;
  line: string;
  code?: string;
  retryAt?: string;
}

/**
 * The reason of a run whose step ended stopped: the Stop's record, with who stopped the run and the words that say so.
 * Only a Stop stores stopped, so the caller passes a record that a Stop wrote.
 */
export function stoppedEndReason(stop: StateReason): StateReason {
  return { ...stop, message: stoppedWords(stop.by) };
}

/** The reason a Stop stores: who stopped the run, a person's login or a planner, is kept when it is known. */
export function stoppedReason(by?: string): StateReason {
  return { code: REASON.stopped, message: stoppedWords(by), ...(by ? { by } : {}) };
}

/** The wait of a docker that does not answer: its code, text and next try. `words` say what did not answer when it was something that docker runs. */
export function dockerWait(
  clock: Clock,
  env: Pick<SwarmloopEnv, 'RECONCILE_MS'>,
  words = 'docker did not answer',
): { code: string; message: string; retryAt: string } {
  const retryAt = nextTryAt(clock.now(), env.RECONCILE_MS);
  return { code: ERROR_CODES.DOCKER_UNAVAILABLE, message: `${words}; next try at ${retryAt}`, retryAt };
}

/** The code, text and next try of a passing outage: a host that did not answer or a docker that is down. Null for any other error. */
export function waitingEnd(
  error: unknown,
  clock: Clock,
  env: Pick<SwarmloopEnv, 'RECONCILE_MS'>,
): { code: string; message: string; retryAt: string } | null {
  if (isHostOutage(error)) {
    return { code: error.code, message: error.message, retryAt: error.retryAt };
  }
  if (error instanceof RendererUnavailable) {
    return dockerWait(clock, env, error.message);
  }
  if (error instanceof SwarmloopError && outsideWaitOf(error)?.code === ERROR_CODES.DOCKER_UNAVAILABLE) {
    return dockerWait(clock, env);
  }
  return null;
}

/** The ending of a step whose error is not a failure: a stop, a git auth wait, an environment that does not build, a passing outage, a full disk, a missing image or a rule for a person to add. Null otherwise. */
export function errorEnd(
  error: unknown,
  startedAt: string,
  clock: Clock,
  env: Pick<SwarmloopEnv, 'RECONCILE_MS'>,
): ErrorEnd | null {
  if (error instanceof StepStopped) {
    // A stop that names no code is not a person's Stop: the step could not go on, and says why.
    return error.code === null
      ? { outcome: 'failed', exitCode: 1, line: `${startedAt} ${error.message}` }
      : { outcome: 'stopped', exitCode: 1, line: `${startedAt} ${error.message}`, code: error.code };
  }
  if (error instanceof ChecksStopped || error instanceof ContainerDropped) {
    return { outcome: 'stopped', exitCode: 1, line: `${startedAt} ${error.message}`, code: REASON.stopped };
  }
  if (error instanceof SwarmloopError && error.code === ERROR_CODES.DISK_LOW) {
    return { outcome: 'waiting', exitCode: 1, line: `${startedAt} ${error.message}`, code: error.code };
  }
  if (error instanceof GitAuthError) {
    return { outcome: 'waiting', exitCode: 0, line: `${startedAt} ${error.message}`, code: error.code };
  }
  if (error instanceof EnvironmentDoesNotBuild) {
    // The repository's environment is what the run waits for: it wakes with a main whose environment builds again.
    return { outcome: 'waiting', exitCode: 0, line: `${startedAt} ${error.message}`, code: REASON.waitsForMain };
  }
  const waiting = waitingEnd(error, clock, env);
  if (waiting) {
    return {
      outcome: 'waiting',
      exitCode: 0,
      line: `${startedAt} ${waiting.message}`,
      code: waiting.code,
      retryAt: waiting.retryAt,
    };
  }
  if (error instanceof GitRulesError || error instanceof GitAuthorRefused || error instanceof NoReplyAddressUnread) {
    // The reason a person reads says what to do as well as what was refused.
    return { outcome: 'waiting', exitCode: 1, line: `${startedAt} ${error.message}. ${error.hint}`, code: error.code };
  }
  if (error instanceof SwarmloopError && IMAGE_ERROR_CODES.includes(error.code)) {
    return { outcome: 'failed', exitCode: 1, line: `${startedAt} ${error.message}`, code: error.code };
  }
  return null;
}
