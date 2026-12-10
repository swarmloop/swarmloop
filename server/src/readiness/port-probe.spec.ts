import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { probePort } from './port-probe';

describe('probePort', () => {
  const original = global.fetch;
  const servers: Server[] = [];

  afterEach(async () => {
    global.fetch = original;
    await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  });

  /** A listener on a free local port that answers every request with this status and body. */
  async function listener(status: number, body: string): Promise<number> {
    const server = createServer((_request, response) => {
      response.statusCode = status;
      response.end(body);
    });
    servers.push(server);
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    return (server.address() as AddressInfo).port;
  }

  /** A port nothing listens on: one that was just given back. */
  async function freePort(): Promise<number> {
    const port = await listener(200, '');
    await new Promise((done) => servers.pop()?.close(done));
    return port;
  }

  it('says the API port is ours when its listener answers with swarmloop /health', async () => {
    const port = await listener(200, '{"status":"ok","paused":false,"containers":0}');
    expect(await probePort('API', port, true)).toMatchObject({ status: 'ok', line: `API port ${port} is ours` });
  });

  it('says the API port is ours when its listener answers 503 the server is busy', async () => {
    const port = await listener(503, '{"message":"the server is busy"}');
    expect(await probePort('API', port, true)).toMatchObject({ status: 'ok', line: `API port ${port} is ours` });
  });

  it('fails for a listener that is not swarmloop', async () => {
    const strangers = [
      await listener(200, 'hello'),
      await listener(200, '{"status":"starting"}'),
      await listener(503, '{"message":"maintenance"}'),
      await listener(500, '{"status":"ok"}'),
    ];
    for (const port of strangers) {
      expect(await probePort('API', port, true)).toEqual({
        status: 'fail',
        line: `API port ${port} is used by another process`,
        short: String(port),
        action: 'stop the other process or change the port',
      });
    }
  });

  it('warns that the server did not answer in time, and does not call the port taken', async () => {
    global.fetch = jest.fn(async () => {
      throw new DOMException('timed out', 'TimeoutError');
    });
    const outcome = await probePort('API', 3920, true);
    expect(outcome).toMatchObject({ status: 'warn', line: 'API port 3920: the server did not answer within 1.5 s' });
    expect(outcome.line).not.toContain('another process');
  });

  it('warns that the port could not be checked, with the error code', async () => {
    global.fetch = jest.fn(async () => {
      throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    });
    expect(await probePort('API', 3920, true)).toMatchObject({
      status: 'warn',
      line: 'API port 3920 could not be checked (ECONNRESET)',
    });
  });

  it('says a port nothing listens on is free', async () => {
    const port = await freePort();
    expect(await probePort('API', port, true)).toMatchObject({ status: 'ok', line: `API port ${port} is free` });
  });

  it('counts any answer on the dashboard port as ours, and a refused connection as free', async () => {
    const port = await listener(200, 'hello');
    expect(await probePort('dashboard', port, false)).toMatchObject({
      status: 'ok',
      line: `dashboard port ${port} is ours`,
    });
    const free = await freePort();
    expect(await probePort('dashboard', free, false)).toMatchObject({
      status: 'ok',
      line: `dashboard port ${free} is free`,
    });
  });
});
