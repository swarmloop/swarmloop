import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, runLogPage } from './api';

function respond(status: number, body: unknown): void {
  const response = { ok: status < 400, status, json: () => Promise.resolve(body) };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api', () => {
  it('throws an ApiError with the status and the message of a 404', async () => {
    respond(404, { message: 'run not found' });

    const failure = await api('/runs/missing').catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({ status: 404, message: 'run not found' });
  });

  it('joins an array message', async () => {
    respond(400, { message: ['a', 'b'] });

    await expect(api('/runs')).rejects.toMatchObject({ status: 400, message: 'a, b' });
  });

  it('falls back to the HTTP status when there is no message', async () => {
    respond(500, {});

    await expect(api('/runs')).rejects.toMatchObject({ status: 500, message: 'HTTP 500' });
  });

  it('says the server is busy for the proxy 503', async () => {
    respond(503, { message: 'the server is busy' });

    await expect(api('/runs')).rejects.toMatchObject({
      status: 503,
      message: 'The server is busy, retrying',
      busy: true,
    });
  });

  it('says the dashboard cannot reach the server for the proxy unreachable 503', async () => {
    respond(503, { message: 'the server is unreachable', code: 'ENOTFOUND' });

    const error = await api('/runs').catch((caught: unknown) => caught);

    expect(error).toMatchObject({ status: 503, busy: true });
    expect((error as Error).message).toContain('ENOTFOUND');
    expect((error as Error).message).toContain('docker compose up -d --force-recreate server dashboard');
  });

  it('keeps the message of a 503 the API sends itself', async () => {
    respond(503, { message: 'docker is down' });

    await expect(api('/runs')).rejects.toMatchObject({ status: 503, message: 'docker is down', busy: false });
  });

  it('sends the session cookie, and X-Swarmloop on a write only', async () => {
    respond(200, {});

    await api('/runs');
    await api('/runs', { method: 'POST' });

    const [read, write] = vi.mocked(globalThis.fetch).mock.calls.map(([, init]) => init);
    expect(read).toMatchObject({ credentials: 'include' });
    expect((read?.headers as Record<string, string>)['X-Swarmloop']).toBeUndefined();
    expect(write).toMatchObject({ credentials: 'include', headers: { 'X-Swarmloop': '1' } });
  });

  it('sends the browser to the login page on a 401, but not when it is there already', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { assign, pathname: '/runs/a', search: '' });
    respond(401, { message: 'log in first' });

    await expect(api('/runs')).rejects.toMatchObject({ status: 401 });
    expect(assign).toHaveBeenCalledWith('/login?next=%2Fruns%2Fa');

    assign.mockClear();
    vi.stubGlobal('location', { assign, pathname: '/login', search: '' });
    await expect(api('/auth/providers')).rejects.toMatchObject({ status: 401 });
    expect(assign).not.toHaveBeenCalled();
  });

  it('passes the page and its query as next on a 401', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { assign, pathname: '/runs/x', search: '?tab=log' });
    respond(401, { message: 'log in first' });

    await expect(api('/runs/x')).rejects.toMatchObject({ status: 401 });

    expect(assign).toHaveBeenCalledWith('/login?next=%2Fruns%2Fx%3Ftab%3Dlog');
  });

  it('returns the body of a successful response', async () => {
    respond(200, { runs: [] });

    await expect(api('/runs')).resolves.toEqual({ runs: [] });
  });
});

/** A fetch that is in flight until the test answers it. */
function holdFetch(): PromiseWithResolvers<Response> {
  const hold = Promise.withResolvers<Response>();
  vi.stubGlobal('fetch', vi.fn().mockReturnValue(hold.promise));
  return hold;
}

const busy = (): string | null => document.body.getAttribute('aria-busy');

describe('the busy mark of the reads in flight', () => {
  it('is on while a call is in flight, and off once it answers', async () => {
    const hold = holdFetch();
    const call = api('/runs');
    expect(busy()).toBe('true');

    hold.resolve(new Response('{"runs":[]}'));

    await expect(call).resolves.toEqual({ runs: [] });
    expect(busy()).toBeNull();
  });

  it('is off after a 401 that sends the browser to the login page', async () => {
    vi.stubGlobal('location', { assign: vi.fn(), pathname: '/runs/a', search: '' });
    const hold = holdFetch();
    const call = api('/runs');

    hold.resolve(new Response('{"message":"log in first"}', { status: 401 }));

    await expect(call).rejects.toMatchObject({ status: 401 });
    expect(busy()).toBeNull();
  });

  it('is off after a busy 503 that the query retries', async () => {
    const hold = holdFetch();
    const call = api('/runs');

    hold.resolve(new Response('{"message":"the server is busy"}', { status: 503 }));

    await expect(call).rejects.toMatchObject({ busy: true });
    expect(busy()).toBeNull();
  });

  it('is off after a 500', async () => {
    const hold = holdFetch();
    const call = api('/runs');

    hold.resolve(new Response('{}', { status: 500 }));

    await expect(call).rejects.toMatchObject({ status: 500 });
    expect(busy()).toBeNull();
  });

  it('is off after a network rejection', async () => {
    const hold = holdFetch();
    const call = api('/runs');

    hold.reject(new TypeError('Failed to fetch'));

    await expect(call).rejects.toThrow('Failed to fetch');
    expect(busy()).toBeNull();
  });

  it('is off after a body that is not JSON', async () => {
    const hold = holdFetch();
    const call = api('/runs');

    hold.resolve(new Response('not json'));

    await expect(call).rejects.toThrow();
    expect(busy()).toBeNull();
  });

  it('is on while runLogPage reads its answer, and off once the page is read', async () => {
    const hold = holdFetch();
    const reading = Promise.withResolvers<void>();
    const page = Promise.withResolvers<unknown>();
    const call = runLogPage('proj-1', 'implement');

    hold.resolve(
      Object.assign(new Response(''), {
        json: () => {
          reading.resolve();
          return page.promise;
        },
      }),
    );

    await reading.promise;
    expect(busy()).toBe('true');

    page.resolve({ text: 'raw log', from: 0, length: 7, messages: [] });

    await expect(call).resolves.toMatchObject({ text: 'raw log' });
    expect(busy()).toBeNull();
  });
});

const PAGE = { text: 'raw log', from: 0, length: 7, messages: [] };

function answer(status: number, body: unknown = PAGE): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('the log request', () => {
  it('reads the log through the API', async () => {
    const fetchMock = answer(200);
    await expect(runLogPage('proj-1', 'implement')).resolves.toMatchObject({ text: 'raw log' });
    expect(fetchMock.mock.calls[0][0]).toBe('/swarmloop-api/runs/proj-1/steps/implement/log');
  });

  it('adds the attempt and encodes every part', async () => {
    const fetchMock = answer(200);
    await runLogPage('../x', 'a/b', 'id&1');
    expect(fetchMock.mock.calls[0][0]).toBe('/swarmloop-api/runs/..%2Fx/steps/a%2Fb/log?attempt=id%261');
  });

  it('sends the session cookie and goes to the login page on a 401', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { assign, pathname: '/runs/a', search: '' });
    const fetchMock = answer(401);

    await expect(runLogPage('proj-1', 'plan')).resolves.toBeNull();

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: 'include' });
    expect(assign).toHaveBeenCalledWith('/login?next=%2Fruns%2Fa');
  });

  it('adds before and size to the query', async () => {
    const fetchMock = answer(200);
    await runLogPage('proj-1', 'implement', 'att-1', { before: 4096, size: 2048 });
    expect(fetchMock.mock.calls[0][0]).toBe(
      '/swarmloop-api/runs/proj-1/steps/implement/log?attempt=att-1&before=4096&size=2048',
    );
  });

  it('sends a before of 0', async () => {
    const fetchMock = answer(200);
    await runLogPage('proj-1', 'implement', undefined, { before: 0 });
    expect(fetchMock.mock.calls[0][0]).toBe('/swarmloop-api/runs/proj-1/steps/implement/log?before=0');
  });

  it('asks for the messages only when the read says so', async () => {
    const fetchMock = answer(200);
    await runLogPage('proj-1', 'setup', undefined, { size: 200, messages: true });
    expect(fetchMock.mock.calls[0][0]).toBe('/swarmloop-api/runs/proj-1/steps/setup/log?size=200&messages=1');
  });

  it('answers null when the API refuses', async () => {
    answer(404);
    await expect(runLogPage('proj-1', 'plan')).resolves.toBeNull();
  });
});

describe('runLogPage', () => {
  it('reads the text, where it starts, where the whole log ends and the messages, for a check command', async () => {
    const page = {
      text: 'b\nc\n',
      from: 1230,
      length: 1234,
      messages: [{ type: 'note', text: 'b\nc\n', code: null }],
    };
    const fetchMock = answer(200, page);
    await expect(runLogPage('proj-1', 'checks', undefined, { size: 200, command: 2 })).resolves.toEqual(page);
    expect(fetchMock.mock.calls[0][0]).toBe('/swarmloop-api/runs/proj-1/steps/checks/log?size=200&command=2');
  });

  it('answers null when the API refuses', async () => {
    answer(404);
    await expect(runLogPage('proj-1', 'plan')).resolves.toBeNull();
  });
});
