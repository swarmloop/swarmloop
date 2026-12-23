import { ERROR_CODES } from '../../contract/reasons/error-codes';
import type { ErrorCode } from '../../contract/reasons/error-codes';
import { outsideWaitOf } from '../../contract/states/waits';

export type ErrorCategory = 'user' | 'project' | 'model' | 'environment' | 'provider' | 'internal';

export class SwarmloopError extends Error {
  readonly code: ErrorCode;
  readonly category: ErrorCategory;

  constructor(message: string, options: { code?: ErrorCode; category?: ErrorCategory } = {}) {
    super(message);
    this.code = options.code ?? ERROR_CODES.STEP_FAILED;
    this.category = options.category ?? 'project';
    this.name = 'SwarmloopError';
  }
}

/** A git command ended with a failure. Its exit status stays, so a caller can tell git's own answer from a run that never reached its host. */
export class GitCommandFailed extends SwarmloopError {
  constructor(
    message: string,
    /** git's exit status; null when the process was killed or never started. */
    readonly exitCode: number | null,
    /** The time limit of the call killed the process. */
    readonly timedOut: boolean,
  ) {
    super(message);
    this.name = 'GitCommandFailed';
  }
}

/** A provider's usage limit that left no agent of the role to take over: the run waits until `resumesAt`. */
export class RuntimeLimit extends SwarmloopError {
  constructor(
    message: string,
    readonly runtime: string,
    /** When the run goes on by itself, UTC, ISO 8601. */
    readonly resumesAt: string,
    readonly window?: string,
    /** UTC, ISO 8601. Absent when the provider's text has no time. */
    readonly resetsAt?: string,
  ) {
    super(message, { code: ERROR_CODES.RUNTIME_LIMIT, category: 'provider' });
    this.name = 'RuntimeLimit';
  }
}

/** A person's token cannot be used any more: the run waits until they reconnect. */
export class GitAuthError extends SwarmloopError {
  constructor(message: string) {
    super(message, { code: ERROR_CODES.GIT_AUTH, category: 'user' });
    this.name = 'GitAuthError';
  }
}

/** A host refused a branch, a commit or a title after the one answer the agent gets: a person puts the rule into the repository. */
export class GitRulesError extends SwarmloopError {
  readonly hint = 'put the rule into .swarmloop.json';

  constructor(
    readonly hostMessage: string,
    readonly refused: string,
  ) {
    super(`${hostMessage} refuses ${refused}`, { code: ERROR_CODES.GIT_RULES, category: 'user' });
    this.name = 'GitRulesError';
  }
}

/** A host refused a push because of a commit's author address, not a name: no agent can change it, so a person decides which address the commits may carry. */
export class GitAuthorRefused extends SwarmloopError {
  readonly hint =
    "let the address show in the host account's email settings, or say which address the run's commits may carry";

  constructor(
    readonly hostMessage: string,
    repo: string,
    readonly commit: string,
    readonly address: string,
  ) {
    super(`${repo}: the host refused commit ${commit} because of its author address ${address} (${hostMessage})`, {
      code: ERROR_CODES.GIT_RULES,
      category: 'user',
    });
    this.name = 'GitAuthorRefused';
  }
}

/** A run's starter has no no-reply address the host shows: no commit of the run can carry their identity, so a person decides. */
export class NoReplyAddressUnread extends SwarmloopError {
  readonly hint: string;

  constructor(
    readonly login: string,
    readonly host: string,
  ) {
    super(`the no-reply address of ${login} on ${host} could not be read, so the run's commits cannot carry it`, {
      code: ERROR_CODES.GIT_RULES,
      category: 'user',
    });
    this.name = 'NoReplyAddressUnread';
    this.hint = `let ${host} show the account's no-reply address, or start the run from an account it gives one for`;
  }
}

/** A host, git or another provider kept failing after the retries: the step waits and tries again at `retryAt`. */
export class HostUnavailable extends SwarmloopError {
  constructor(
    readonly host: string,
    readonly detail: string,
    /** When the next automatic try happens, UTC, ISO 8601. */
    readonly retryAt: string,
  ) {
    super(`${host} did not answer: ${detail}; next try at ${retryAt}`, {
      code: ERROR_CODES.HOST_UNAVAILABLE,
      category: 'provider',
    });
    this.name = 'HostUnavailable';
  }
}

/** Whether an error is a host's outage, read through the outside-wait table. */
export function isHostOutage(error: unknown): error is HostUnavailable {
  return error instanceof SwarmloopError && outsideWaitOf(error)?.code === ERROR_CODES.HOST_UNAVAILABLE;
}

/** Whether an error is a provider's usage limit, read through the outside-wait table. */
export function isUsageLimit(error: unknown): error is RuntimeLimit {
  return error instanceof SwarmloopError && outsideWaitOf(error)?.code === ERROR_CODES.RUNTIME_LIMIT;
}

export class FetchFailed extends SwarmloopError {
  constructor(
    message: string,
    /** The HTTP status of the call that failed; null when no response came. */
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'FetchFailed';
  }
}

/** The code host refused a merge because the branch conflicts with its target. */
export class MergeConflict extends FetchFailed {
  constructor(message: string, status: number | null = null) {
    super(message, status);
    this.name = 'MergeConflict';
  }
}

/** The code host refused to open a request because the branch has no commit its target does not have. */
export class NothingToMerge extends FetchFailed {
  constructor(message: string, status: number | null = null) {
    super(message, status);
    this.name = 'NothingToMerge';
  }
}

export class IssueNotFound extends FetchFailed {
  constructor(message: string, status: number | null = null) {
    super(message, status);
    this.name = 'IssueNotFound';
  }
}

export class PasteNeeded extends SwarmloopError {
  constructor(readonly url: string) {
    super(`paste needed for ${url}`);
    this.name = 'PasteNeeded';
  }
}
