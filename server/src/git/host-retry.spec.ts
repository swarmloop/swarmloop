import { FetchFailed, GitCommandFailed, HostUnavailable, SwarmloopError } from '../core/errors/swarmloop-error';
import { runInHaltScope } from '../core/runtime/halt-scope';
import { StepStopped } from '../agent/run/step-stopped';
import { withGitHostRetries } from './host-retry';

const clock = { now: () => Date.parse('2026-11-12T10:00:00.000Z'), iso: () => '2026-11-12T10:00:00.000Z' };
const timing = { sleep: () => Promise.resolve(), random: () => 0 };
const remote = 'https://github.com/x/y.git';
const TLS = 'fetch failed: fatal: gnutls_handshake() failed: The TLS connection was non-properly terminated';

const answered = () => Promise.resolve();
const refused = (status: number) => () =>
  Promise.reject(new FetchFailed(status === 404 ? 'read failed: HTTP 404' : 'GITHUB_TOKEN was rejected', status));

function failing(exitCode: number | null, text = TLS, timedOut = false): GitCommandFailed {
  return new GitCommandFailed(text, exitCode, timedOut);
}

describe('withGitHostRetries', () => {
  it('waits with the host name and the next try after 5 tries that git ended without an answer, whatever its text, and no secret', async () => {
    let calls = 0;
    const error = await withGitHostRetries(
      'https://x-token:s3cret@github.com/x/y.git',
      clock,
      () => {
        calls += 1;
        return Promise.reject(failing(128, `${TLS} s3cret`));
      },
      answered,
      's3cret',
      timing,
    ).catch((caught: unknown) => caught);
    expect(calls).toBe(5);
    expect(error).toBeInstanceOf(HostUnavailable);
    expect((error as HostUnavailable).message).toBe(
      'github.com did not answer: fetch failed: fatal: gnutls_handshake() failed: The TLS connection was non-properly terminated ***; next try at 2026-11-12T10:05:00.000Z',
    );
  });

  it.each([401, 403])(
    'fails with the host reason when the tries are used up and the API answers %s',
    async (status) => {
      const error = await withGitHostRetries(
        remote,
        clock,
        () => Promise.reject(failing(128)),
        refused(status),
        undefined,
        timing,
      ).catch((caught: unknown) => caught);
      expect(error).not.toBeInstanceOf(HostUnavailable);
      expect((error as Error).message).toBe('GITHUB_TOKEN was rejected');
    },
  );

  it('fails saying the host has no such repository when the API answers 404', async () => {
    await expect(
      withGitHostRetries(remote, clock, () => Promise.reject(failing(128)), refused(404), undefined, timing),
    ).rejects.toThrow('github.com has no such repository (HTTP 404)');
  });

  it('fails with its reason when the read cannot reach the host for a missing token or code host', async () => {
    const read = () => Promise.reject(new SwarmloopError('GITHUB_TOKEN is missing'));
    const error = await withGitHostRetries(
      remote,
      clock,
      () => Promise.reject(failing(128)),
      read,
      undefined,
      timing,
    ).catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(HostUnavailable);
    expect((error as Error).message).toBe('GITHUB_TOKEN is missing');
  });

  it('ends at the first failure when no code host stands behind the remote', async () => {
    let calls = 0;
    const error = await withGitHostRetries(
      remote,
      clock,
      () => {
        calls += 1;
        return Promise.reject(failing(128));
      },
      null,
      undefined,
      timing,
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitCommandFailed);
    expect(calls).toBe(1);
  });

  it('waits when the API read itself does not answer', async () => {
    const read = () => Promise.reject(new HostUnavailable('api.github.com', 'HTTP 503', '2026-11-12T10:05:00.000Z'));
    const error = await withGitHostRetries(
      remote,
      clock,
      () => Promise.reject(failing(128)),
      read,
      undefined,
      timing,
    ).catch((caught: unknown) => caught);
    expect((error as HostUnavailable).message).toContain('github.com did not answer: fetch failed');
  });

  it('passes the answer of git itself through at the first try without asking the API', async () => {
    let calls = 0;
    const read = () => Promise.reject(new Error('the API was asked'));
    const error = await withGitHostRetries(
      remote,
      clock,
      () => {
        calls += 1;
        return Promise.reject(failing(1, 'push failed: pre-receive hook declined'));
      },
      read,
      undefined,
      timing,
    ).catch((caught: unknown) => caught);
    expect((error as Error).message).toBe('push failed: pre-receive hook declined');
    expect(calls).toBe(1);
  });

  it('runs again after a kill at the time limit and returns the later answer', async () => {
    let calls = 0;
    const result = await withGitHostRetries(
      remote,
      clock,
      () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(failing(null, 'git fetch timed out after 180 s', true))
          : Promise.resolve('ok');
      },
      answered,
      undefined,
      timing,
    );
    expect(result).toBe('ok');
    expect(calls).toBe(2);
  });

  it('runs again after a raw git error with exit 128', async () => {
    let calls = 0;
    const result = await withGitHostRetries(
      remote,
      clock,
      () => {
        calls += 1;
        return calls === 1 ? Promise.reject(Object.assign(new Error('x'), { code: 128 })) : Promise.resolve('ok');
      },
      answered,
      undefined,
      timing,
    );
    expect(result).toBe('ok');
  });

  it('names the same next try for two failures inside one try', async () => {
    const fail = (now: number) =>
      withGitHostRetries(
        remote,
        { now: () => now, iso: () => new Date(now).toISOString() },
        () => Promise.reject(failing(128)),
        answered,
        undefined,
        timing,
      ).catch((caught: unknown) => caught as HostUnavailable);
    const first = await fail(clock.now());
    const second = await fail(clock.now() + 60_000);
    expect(second.retryAt).toBe(first.retryAt);
  });
});

describe('withGitHostRetries under a halt', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('ends the retry sleep at once with the halt, with no later try and no host outage', async () => {
    jest.useFakeTimers();
    const halt = new AbortController();
    let calls = 0;
    const pending = runInHaltScope(halt.signal, () =>
      withGitHostRetries(
        remote,
        clock,
        () => {
          calls += 1;
          return Promise.reject(failing(128));
        },
        answered,
        undefined,
        { random: () => 1 },
      ),
    ).catch((caught: unknown) => caught);
    // The first try fails and the default retry sleep starts, pending on fake time, before the halt lands.
    await jest.advanceTimersByTimeAsync(0);
    halt.abort(new StepStopped());
    const error = await pending;

    expect(error).toBeInstanceOf(StepStopped);
    expect(error).not.toBeInstanceOf(HostUnavailable);
    expect(calls).toBe(1);
  });

  it('ends the API read that the halt cut with the halt, not with a host outage', async () => {
    const halt = new AbortController();
    let calls = 0;
    const cutRead = () => {
      halt.abort(new StepStopped());
      return Promise.reject(new TypeError('fetch failed'));
    };
    const error = await runInHaltScope(halt.signal, () =>
      withGitHostRetries(
        remote,
        clock,
        () => {
          calls += 1;
          return Promise.reject(failing(128));
        },
        cutRead,
        undefined,
        timing,
      ),
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StepStopped);
    expect(error).not.toBeInstanceOf(HostUnavailable);
    expect(calls).toBe(5);
  });
});
