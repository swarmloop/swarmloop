import type { CodeHostServerEnv } from '../../../config/env/env';
import type { Clock } from '../../../core/clock';
import { GitRuleRefused } from '../../../core/errors/git-rule-refused';
import { FetchFailed, HostUnavailable, isHostOutage, SwarmloopError } from '../../../core/errors/swarmloop-error';
import { nextTryAt } from '../../../contract/states/waits';
import { HOST_RETRY_MS, request } from '../../http';
import { configuredHost } from './provider-message';
import { remoteProject } from '../remote-project';
import { haltSignal } from '../../../core/runtime/halt-scope';

/** The env keys a code host reads. */
export type CodeHostEnv = CodeHostServerEnv;

/** One call of a host's API. */
export interface HostCall {
  url: string;
  method: string;
  payload?: string;
}

function rateLimited(headers: { get(name: string): string | null }): boolean {
  return (
    headers.get('retry-after') !== null ||
    ['x-ratelimit-remaining', 'ratelimit-remaining'].some((name) => headers.get(name) === '0')
  );
}

/** The HTTP plumbing every code host shares: credentials, status checks and error mapping. */
export abstract class HostCalls {
  constructor(
    protected readonly env: CodeHostEnv,
    protected readonly clock: Clock,
    protected readonly failure: string,
    private readonly rejectedToken: string,
  ) {}

  protected credentials(): { root: string; headers: Record<string, string> } {
    const missing = this.credentialKeys().find((name) => !this.env[name]);
    if (missing) {
      throw new SwarmloopError(`${missing} is missing`);
    }
    return this.endpoint(this.env);
  }

  protected abstract credentialKeys(): readonly (keyof CodeHostEnv)[];

  protected abstract endpoint(env: CodeHostEnv): { root: string; headers: Record<string, string> };

  protected hostRequest(
    url: string,
    headers: Record<string, string>,
    init: { method?: string; body?: string; hostError?: (body: Buffer) => string | null } = {},
  ): ReturnType<typeof request> {
    return request(this.clock, url, headers, init);
  }

  protected async readJson(
    url: string,
    headers: Record<string, string>,
    body?: string,
    failure = this.failure,
  ): Promise<unknown> {
    const response = await this.hostRequest(url, headers, body === undefined ? {} : { method: 'POST', body });
    this.assertStatus(response, failure);
    return this.parse(response.body, failure);
  }

  /** The access the host's token needs to read a project's CI, as the wait for a refusal names it. */
  protected abstract readonly ciAccess: string;

  /**
   * The wait for a host that does not show a project's CI: a person fixes the token's access, and the next try reads
   * it again.
   */
  protected ciRefused(cause: string, project: string): HostUnavailable {
    return new HostUnavailable(
      this.apiHost(),
      `${cause}: the token may not read the CI of ${project} (needs ${this.ciAccess})`,
      nextTryAt(this.clock.now(), HOST_RETRY_MS),
    );
  }

  /**
   * Reads a JSON answer about a project's CI. A 403 that no rate limit gave, or a 404, is the host refusing to show the
   * CI: the wait of `ciRefused`. A 401 is a rejected token; a 403 from a rate limit is a failed read.
   */
  protected async readCiJson(
    project: string,
    url: string,
    headers: Record<string, string>,
    failure: string,
  ): Promise<unknown> {
    const response = await this.hostRequest(url, headers);
    if ((response.status === 403 && !rateLimited(response.headers)) || response.status === 404) {
      throw this.ciRefused(`HTTP ${response.status}`, project);
    }
    this.assertStatus(response, failure);
    return this.parse(response.body, failure);
  }

  /**
   * Reads a JSON answer about an account. A 404, or a 403 that no rate limit gave, is the host refusing to show the
   * account: null. A 403 from a rate limit is the outage wait; a 401 is a rejected token and keeps its own error.
   */
  protected async readAccountJson(url: string, headers: Record<string, string>): Promise<unknown> {
    const response = await this.hostRequest(url, headers);
    if (response.status === 403 && rateLimited(response.headers)) {
      throw new HostUnavailable(
        this.apiHost(),
        'HTTP 403: rate limit reached',
        nextTryAt(this.clock.now(), HOST_RETRY_MS),
      );
    }
    if (response.status === 403 || response.status === 404) {
      return null;
    }
    this.assertStatus(response, this.failure);
    return this.parse(response.body);
  }

  protected parse(body: Buffer, failure = this.failure): unknown {
    try {
      return JSON.parse(body.toString('utf8')) as unknown;
    } catch {
      throw new FetchFailed(failure);
    }
  }

  protected send(call: HostCall, headers: Record<string, string>): ReturnType<typeof request> {
    return this.hostRequest(
      call.url,
      { ...headers, 'Content-Type': 'application/json' },
      {
        method: call.method,
        body: call.payload,
      },
    );
  }

  protected remoteOnBase(origin: string, baseUrl: string): { host: string; project: string } | null {
    try {
      const remote = remoteProject(origin);
      const host = configuredHost(baseUrl);
      if (!host || remote.host.toLowerCase() !== host) {
        return null;
      }
      return { host, project: remote.project };
    } catch {
      return null;
    }
  }

  protected apiHost(): string {
    return new URL(this.endpoint(this.env).root).hostname;
  }

  protected assertStatus(response: { status: number; url: string }, failure: string): void {
    const { status } = response;
    if (status === 401 || status === 403) {
      const host = new URL(response.url).hostname;
      throw new FetchFailed(
        host === this.apiHost() ? this.rejectedToken : `job log unavailable: HTTP ${status} from ${host}`,
        status,
      );
    }
    if (status < 200 || status >= 300) {
      throw new FetchFailed(`${failure}: HTTP ${status}`, status);
    }
  }

  protected rethrow(error: unknown): never {
    // A halt of the step is not a host's answer: it is thrown as it is, never wrapped as a refusal.
    haltSignal()?.throwIfAborted();
    if (error instanceof FetchFailed || isHostOutage(error) || error instanceof GitRuleRefused) {
      throw error;
    }
    const message = error instanceof Error ? error.message : this.failure;
    if (error instanceof SwarmloopError) {
      throw error;
    }
    throw new FetchFailed(message);
  }
}
