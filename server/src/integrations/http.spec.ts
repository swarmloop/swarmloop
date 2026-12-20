import type { StepEventDraft } from '../contract/steps/step-events';
import { runInStepScope } from '../core/output/step-event-scope';
import { nextTryAt } from '../contract/states/waits';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { HostUnavailable } from '../core/errors/swarmloop-error';
import { HOST_RETRY_MS, request } from './http';

type Answer = number | Error | { status: number; retryAfter?: string; body?: string };

/** A fetch that answers from a script, one answer per try; the last one repeats. */
function scriptedFetch(answers: Answer[]): string[] {
  const tries: string[] = [];
  let index = 0;
  global.fetch = (async (url: string) => {
    tries.push(url);
    const answer = answers[Math.min(index, answers.length - 1)];
    index += 1;
    if (answer instanceof Error) {
      throw answer;
    }
    const { status, retryAfter = null, body = '{}' } = typeof answer === 'number' ? { status: answer } : answer;
    return {
      status,
      ok: status < 300,
      url,
      headers: { get: (name: string) => (name === 'retry-after' ? retryAfter : null) },
      arrayBuffer: async () => Buffer.from(body),
    };
  }) as unknown as typeof fetch;
  return tries;
}

const URL_ = 'https://api.example.com/x?token=secret';

describe('request retry policy', () => {
  const original = global.fetch;
  const clock = new FakeClock();
  const sleeps: number[] = [];
  const timing = {
    sleep: async (ms: number): Promise<void> => {
      sleeps.push(ms);
    },
    random: () => 1,
  };
  const call = () => request(clock, URL_, {}, {}, timing);
  beforeEach(() => {
    sleeps.length = 0;
  });
  afterEach(() => {
    global.fetch = original;
  });

  it.each([408, 425, 429, 500, 502, 503, 504])('retries %i and returns the answer that follows', async (status) => {
    const fetched = scriptedFetch([status, 200]);
    const response = await call();
    expect(response.status).toBe(200);
    expect(fetched).toHaveLength(2);
  });

  it.each([401, 403, 404, 422])('returns %i after one try', async (status) => {
    const fetched = scriptedFetch([status, 200]);
    const response = await call();
    expect(response.status).toBe(status);
    expect(fetched).toHaveLength(1);
  });

  it('retries a network error and a timeout', async () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    const fetched = scriptedFetch([new TypeError('fetch failed'), timeout, 200]);
    expect((await call()).status).toBe(200);
    expect(fetched).toHaveLength(3);
  });

  it('honours Retry-After in seconds and as a date', async () => {
    scriptedFetch([
      { status: 429, retryAfter: '7' },
      { status: 503, retryAfter: new Date(clock.now() + 3000).toUTCString() },
      200,
    ]);
    await call();
    expect(sleeps).toEqual([7000, 3000]);
  });

  it('gives up after 5 tries with HostUnavailable and a next try 5 minutes after the last', async () => {
    const fetched = scriptedFetch([503]);
    const error = await call().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HostUnavailable);
    expect(error).toMatchObject({
      host: 'api.example.com',
      detail: 'HTTP 503',
      retryAt: nextTryAt(clock.now(), HOST_RETRY_MS),
    });
    expect(fetched).toHaveLength(5);
    expect(sleeps).toHaveLength(4);
  });

  describe('a 2xx answer that the host hook names as its own error', () => {
    const hostError = (body: Buffer): string | null => (body.toString() === 'broken' ? 'host broke' : null);
    const callHooked = () => request(clock, URL_, {}, { hostError }, timing);

    it('retries it and returns the answer that follows', async () => {
      const fetched = scriptedFetch([
        { status: 200, body: 'broken' },
        { status: 200, body: 'fine' },
      ]);
      const response = await callHooked();
      expect(response.body.toString()).toBe('fine');
      expect(fetched).toHaveLength(2);
    });

    it('gives up after 5 tries with HostUnavailable and the detail the hook gave', async () => {
      const fetched = scriptedFetch([{ status: 200, body: 'broken' }]);
      const error = await callHooked().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(HostUnavailable);
      expect(error).toMatchObject({ detail: 'host broke', retryAt: nextTryAt(clock.now(), HOST_RETRY_MS) });
      expect(fetched).toHaveLength(5);
      expect(sleeps).toHaveLength(4);
    });

    it('does not ask the hook about a non-2xx answer', async () => {
      const fetched = scriptedFetch([{ status: 422, body: 'broken' }]);
      expect((await callHooked()).status).toBe(422);
      expect(fetched).toHaveLength(1);
    });
  });

  it('names the same next try for two failures inside one try', async () => {
    scriptedFetch([503]);
    const first = (await call().catch((caught: unknown) => caught)) as HostUnavailable;
    clock.advance(60_000);
    const second = (await call().catch((caught: unknown) => caught)) as HostUnavailable;
    expect(second.retryAt).toBe(first.retryAt);
  });

  it('reports a network error that never clears by its message', async () => {
    scriptedFetch([new TypeError('fetch failed')]);
    await expect(call()).rejects.toMatchObject({ detail: 'fetch failed' });
  });

  describe('the http.call step event', () => {
    const recorded = async (run: () => Promise<unknown>): Promise<StepEventDraft[]> => {
      const events: StepEventDraft[] = [];
      await runInStepScope(
        {
          runId: 1,
          attemptId: 'attempt-1',
          step: 'commit',
          root: '/srv/root',
          clock,
          sink: (event) => {
            events.push(event);
            return Promise.resolve();
          },
        },
        () => run().catch(() => undefined),
      );
      return events;
    };

    it('records one call without the secret, whatever the number of tries', async () => {
      scriptedFetch([502, 502, 200]);
      const events = await recorded(call);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        kind: 'http.call',
        method: 'GET',
        statusCode: 200,
        url: 'https://api.example.com/x',
      });
    });

    it('records the status of the last try when the tries run out', async () => {
      scriptedFetch([503]);
      const events = await recorded(call);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ kind: 'http.call', statusCode: 503, url: 'https://api.example.com/x' });
    });
  });
});
