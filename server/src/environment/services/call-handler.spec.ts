import { request, type IncomingMessage } from 'http';
import { openCallHandler, type CallHandler } from './call-handler';
import { ServiceExec } from './service-exec';
import { fakeDocker, fakeSpawn } from './service-exec.spec-helpers';

const CONTAINER = 'swarmloop-check-r1-0-db';

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

function replyOf(res: IncomingMessage, done: (reply: Reply) => void): void {
  let answer = '';
  res.on('data', (chunk: Buffer) => (answer += chunk.toString('utf8')));
  res.on('end', () => done({ status: res.statusCode ?? 0, body: JSON.parse(answer) as Reply['body'] }));
}

/** One request to the handler's target; `text` is sent as it is, so a body that is not JSON can be sent too. */
function call(target: string, path: string, text: string, method = 'POST'): Promise<Reply> {
  const [host, port] = target.split(':');
  return new Promise((resolve, reject) => {
    const req = request({ host, port: Number(port), path, method, agent: false }, (res) => replyOf(res, resolve));
    req.on('error', reject);
    req.end(text);
  });
}

/** A request whose headers the handler has taken (it answered 100 Continue) and whose body is still to come. */
function lateCall(
  target: string,
  path: string,
): { continued: Promise<void>; finish: (body: object) => Promise<Reply> } {
  const [host, port] = target.split(':');
  const req = request({
    host,
    port: Number(port),
    path,
    method: 'POST',
    agent: false,
    headers: { expect: '100-continue' },
  });
  const continued = new Promise<void>((resolve) => req.once('continue', resolve));
  const answered = new Promise<Reply>((resolve, reject) => {
    req.on('response', (res) => replyOf(res, resolve));
    req.on('error', reject);
  });
  req.flushHeaders();
  return {
    continued,
    finish: (body) => {
      req.end(JSON.stringify(body));
      return answered;
    },
  };
}

const post = (target: string, path: string, body: object): Promise<Reply> => call(target, path, JSON.stringify(body));

describe('openCallHandler', () => {
  const open: CallHandler[] = [];

  async function setup(allowFrom = '127.0.0.1', spawnFails?: Error, holdDocker = false) {
    const spawned = fakeSpawn(spawnFails);
    const docker = fakeDocker(undefined, holdDocker);
    const handler = await openCallHandler({
      services: new Map([['db', CONTAINER]]),
      bind: '127.0.0.1',
      allowFrom,
      exec: new ServiceExec({ spawn: spawned.spawn, docker: docker.docker }),
    });
    open.push(handler);
    return { handler, spawned, docker };
  }

  beforeEach(() => {
    // Sockets and streams need the real next tick and microtasks; only the time limit of a command is faked.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  });

  afterEach(async () => {
    await Promise.all(open.splice(0).map((handler) => handler.close()));
    jest.useRealTimers();
  });

  it('runs a command in the container of a known service and answers its output, error output and exit code', async () => {
    const { handler, spawned } = await setup();
    const answered = post(handler.target, '/exec', { service: 'db', args: ['ls', '-l'], input: 'in', env: { A: 'b' } });
    const child = await spawned.child(0);
    await child.finish({ stdout: 'out\n', stderr: 'err\n', code: 3 });
    expect(await answered).toEqual({
      status: 200,
      body: { stdout: 'out\n', stderr: 'err\n', exitCode: 3, timedOut: false },
    });
    expect(spawned.calls).toEqual([['exec', '-i', '--env', 'A=b', CONTAINER, 'ls', '-l']]);
    expect(await child.input).toBe('in');
  });

  it('refuses a service the step or check does not have with that reason, and starts nothing', async () => {
    const { handler, spawned, docker } = await setup();
    expect(await post(handler.target, '/exec', { service: 'other', args: ['ls'] })).toEqual({
      status: 404,
      body: { error: 'no service other in this step or check' },
    });
    expect((await post(handler.target, '/restart', { service: CONTAINER })).status).toBe(404);
    expect(spawned.calls).toEqual([]);
    expect(docker.calls).toEqual([]);
  });

  it('kills a command past its limit, restarts the service and says the time ran out', async () => {
    const { handler, spawned, docker } = await setup();
    const answered = post(handler.target, '/exec', { service: 'db', args: ['sleep', '9'], timeoutMs: 5000 });
    await spawned.child(0);
    jest.advanceTimersByTime(5000);
    expect(await answered).toEqual({
      status: 200,
      body: {
        stdout: '',
        stderr: '',
        exitCode: 124,
        timedOut: true,
        message: 'the command ran out of its 5 s limit; service db was restarted',
      },
    });
    expect(docker.calls).toEqual([['restart', CONTAINER]]);
  });

  it('restarts the container of a named service', async () => {
    const { handler, docker } = await setup();
    expect(await post(handler.target, '/restart', { service: 'db' })).toEqual({
      status: 200,
      body: { restarted: true },
    });
    expect(docker.calls).toEqual([['restart', CONTAINER]]);
  });

  it('refuses every caller but the one address it is allowed from, and starts nothing', async () => {
    const { handler, spawned, docker } = await setup('127.0.0.2');
    expect(await post(handler.target, '/exec', { service: 'db', args: ['ls'] })).toEqual({
      status: 403,
      body: { error: 'only the egress proxy may call' },
    });
    expect((await post(handler.target, '/restart', { service: 'db' })).status).toBe(403);
    expect(spawned.calls).toEqual([]);
    expect(docker.calls).toEqual([]);
  });

  it('refuses a body that is not JSON, or that names a field wrongly', async () => {
    const { handler, spawned } = await setup();
    expect(await call(handler.target, '/exec', '{')).toEqual({
      status: 400,
      body: { error: 'the body must be JSON' },
    });
    const wrong = await post(handler.target, '/exec', { service: 'db', args: [] });
    expect(wrong.status).toBe(400);
    expect(String(wrong.body.error)).toContain('args');
    expect(spawned.calls).toEqual([]);
  });

  it('answers 404 to another path or method', async () => {
    const { handler } = await setup();
    expect((await post(handler.target, '/other', { service: 'db' })).status).toBe(404);
    expect((await call(handler.target, '/exec', '', 'GET')).body).toEqual({ error: 'no such call' });
  });

  it('answers 502 with the reason when docker exec cannot start', async () => {
    const { handler } = await setup('127.0.0.1', new Error('spawn docker ENOENT'));
    expect(await post(handler.target, '/exec', { service: 'db', args: ['ls'] })).toEqual({
      status: 502,
      body: { error: 'docker exec could not start: spawn docker ENOENT' },
    });
  });

  it('kills a command that still runs when it closes, and refuses a new connection after', async () => {
    const { handler, spawned } = await setup();
    const answered = post(handler.target, '/exec', { service: 'db', args: ['sleep', '9'] });
    const child = await spawned.child(0);
    await handler.close();
    expect(child.signals).toEqual(['SIGKILL']);
    expect((await answered).status).toBe(200);
    await expect(post(handler.target, '/restart', { service: 'db' })).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
  });

  it('refuses a call that arrives while it closes, and waits only for the call that was running', async () => {
    const { handler, docker, spawned } = await setup('127.0.0.1', undefined, true);
    const running = post(handler.target, '/restart', { service: 'db' });
    await docker.called;
    const late = lateCall(handler.target, '/exec');
    await late.continued;
    const closing = handler.close();
    expect(await late.finish({ service: 'db', args: ['ls'] })).toEqual({
      status: 503,
      body: { error: 'the call handler is closing' },
    });
    expect(spawned.calls).toEqual([]);
    docker.release();
    await closing;
    expect((await running).body).toEqual({ restarted: true });
    expect(docker.calls).toEqual([['restart', CONTAINER]]);
  });

  it('rejects when its address cannot be bound', async () => {
    await expect(
      openCallHandler({
        services: new Map(),
        bind: '203.0.113.9',
        allowFrom: '127.0.0.1',
        exec: new ServiceExec({ spawn: fakeSpawn().spawn, docker: fakeDocker().docker }),
      }),
    ).rejects.toMatchObject({ code: 'EADDRNOTAVAIL' });
  });
});
