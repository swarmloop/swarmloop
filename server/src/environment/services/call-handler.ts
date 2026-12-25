import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http';
import { parseExecRequest, parseRestartRequest, type Parsed } from './call-request';
import type { ExecCommand, ExecResult } from './service-exec';

const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** What the handler asks of the one that runs commands in a service: ServiceExec. */
interface CallExec {
  run(command: ExecCommand): Promise<ExecResult>;
  restart(service: string, container: string): Promise<void>;
}

interface CallHandlerOptions {
  /** The services of one step or check, by name, with the container of each. A caller names a service, never a container. */
  services: Map<string, string>;
  /** The address to listen on (RENDER_SERVER_ADDRESS in production). */
  bind: string;
  /** The one remote address that may call (the egress proxy's address on the network). */
  allowFrom: string;
  exec: CallExec;
}

export interface CallHandler {
  /** Where the egress proxy's call door leads, as host:port. */
  target: string;
  /** Kills the commands that still run, waits for their answers and closes the server before it returns. */
  close(): Promise<void>;
}

interface Answer {
  status: number;
  body: object;
}

const refusal = (status: number, error: string): Answer => ({ status, body: { error } });

function reply(res: ServerResponse, answer: Answer): void {
  res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
}

/** The body of a request, or null past the limit (the rest is read and dropped). */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) {
        chunks.push(chunk);
      }
    });
    req.on('end', () => resolve(size <= MAX_BODY_BYTES ? Buffer.concat(chunks).toString('utf8') : null));
    req.on('error', reject);
    req.on('close', () => reject(new Error('the connection closed before the body ended')));
  });
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The calls of one step's or check's services, answered over HTTP to the egress proxy only. */
class CallServer {
  readonly server: Server = createServer((req, res) => {
    this.handle(req, res).catch((error: unknown) => reply(res, refusal(500, messageOf(error))));
  });
  private readonly running = new Set<Promise<void>>();
  private readonly abort = new AbortController();

  constructor(private readonly options: CallHandlerOptions) {}

  /** Stops accepting first and refuses any call that arrives after, so the calls waited for are all there are. */
  async close(): Promise<void> {
    this.abort.abort();
    const stopped = new Promise<void>((resolve) => this.server.close(() => resolve()));
    await Promise.all(this.running);
    this.server.closeAllConnections();
    await stopped;
  }

  private isAllowed(remoteAddress: string | undefined): boolean {
    return remoteAddress?.replace(/^::ffff:/, '') === this.options.allowFrom;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.isAllowed(req.socket.remoteAddress)) {
      return reply(res, refusal(403, 'only the egress proxy may call'));
    }
    const path = (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || (path !== '/exec' && path !== '/restart')) {
      return reply(res, refusal(404, 'no such call'));
    }
    const text = await readBody(req);
    if (text === null) {
      return reply(res, refusal(413, 'the body is larger than 16 MiB'));
    }
    const body = parseJson(text);
    if (!body.ok) {
      return reply(res, refusal(400, 'the body must be JSON'));
    }
    this.work(res, () => (path === '/exec' ? this.exec(body.value) : this.restart(body.value)));
  }

  /** Runs one call and tracks it, so close waits for its answer. A rejection of the exec answers 502. */
  private work(res: ServerResponse, call: () => Promise<Answer>): void {
    if (this.abort.signal.aborted) {
      return reply(res, refusal(503, 'the call handler is closing'));
    }
    const running = call()
      .catch((error: unknown) => refusal(502, messageOf(error)))
      .then((answer) => reply(res, answer));
    this.running.add(running);
    void running.finally(() => this.running.delete(running));
  }

  private async exec(body: unknown): Promise<Answer> {
    return this.inService(parseExecRequest(body), async (request, container) => ({
      status: 200,
      body: await this.options.exec.run({ ...request, container, signal: this.abort.signal }),
    }));
  }

  private async restart(body: unknown): Promise<Answer> {
    return this.inService(parseRestartRequest(body), async (request, container) => {
      await this.options.exec.restart(request.service, container);
      return { status: 200, body: { restarted: true } };
    });
  }

  /** A body the parser refuses is 400; a service this step or check lacks is 404 with that reason. */
  private async inService<T extends { service: string }>(
    parsed: Parsed<T>,
    call: (request: T, container: string) => Promise<Answer>,
  ): Promise<Answer> {
    if (!parsed.ok) {
      return refusal(400, parsed.error);
    }
    const container = this.options.services.get(parsed.value.service);
    if (container === undefined) {
      return refusal(404, `no service ${parsed.value.service} in this step or check`);
    }
    return call(parsed.value, container);
  }
}

/** Starts the handler of one step's or check's services on a port of its own. Rejects when the address cannot be bound. */
export async function openCallHandler(options: CallHandlerOptions): Promise<CallHandler> {
  const calls = new CallServer(options);
  const port = await new Promise<number>((resolve, reject) => {
    calls.server.once('error', reject);
    calls.server.listen(0, options.bind, () => {
      const address = calls.server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
  return { target: `${options.bind}:${port}`, close: () => calls.close() };
}
