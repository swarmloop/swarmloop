import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http';
import type { Duplex } from 'stream';
import {
  createScope,
  fromBrowser,
  fromClient,
  takeReleased,
  takeUpstream,
  type CdpMessage,
  type CdpScope,
} from './cdp-scope';
import { TargetOwners } from './target-owners';
import { acceptKey, encodeFrame, FrameDecoder, FrameTooLarge, OPCODE } from './ws-frames';

/** The server's fixed address on swarmloop-render (compose.yml). */
export const RENDER_SERVER_ADDRESS = '198.19.0.4';

const BROWSER_PATH = '/devtools/browser/';

interface BrowserVersion {
  webSocketDebuggerUrl: string;
  [key: string]: unknown;
}

async function readVersion(browserUrl: string, signal: AbortSignal): Promise<BrowserVersion> {
  const response = await fetch(`${browserUrl}/json/version`, { signal });
  if (!response.ok) throw new Error(`The renderer answered ${response.status} to /json/version`);
  return (await response.json()) as BrowserVersion;
}

function parseMessage(text: string): CdpMessage | null {
  try {
    return JSON.parse(text) as CdpMessage;
  } catch {
    return null;
  }
}

function closeCode(code: number): Buffer {
  const payload = Buffer.alloc(2);
  payload.writeUInt16BE(code);
  return payload;
}

/** One client of the relay: its socket, its own upstream connection and its scope: the targets of its own in the one context. */
class RelayConnection {
  private readonly decoder = new FrameDecoder();
  private readonly scope: CdpScope;
  private upstream: WebSocket | null = null;
  private queue: string[] = [];
  private stopped = false;
  private readonly abort = new AbortController();
  /** Settles when the read of the browser's version and the opening of the upstream have ended. */
  private readonly connecting: Promise<void>;
  private readonly unsubscribe: () => void;
  private settle: () => void = () => undefined;
  /** Resolves when the upstream is closed or was never opened. */
  readonly closed = new Promise<void>((resolve) => {
    this.settle = resolve;
  });

  constructor(
    private readonly socket: Duplex,
    browserUrl: string,
    contextId: string,
    private readonly owners: TargetOwners,
    private readonly warn: (text: string) => void,
  ) {
    this.scope = createScope(contextId, owners);
    this.unsubscribe = owners.onChange(() => this.flush());
    socket.on('data', (chunk: Buffer) => this.fromSocket(chunk));
    socket.on('close', () => this.stop());
    socket.on('error', () => this.stop());
    this.connecting = this.connectUpstream(browserUrl).catch((error: unknown) => {
      if (!this.abort.signal.aborted) {
        this.warn(
          `The renderer's browser could not be reached: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      this.stop();
    });
  }

  stop(): void {
    this.socket.destroy();
    this.closeUpstream();
    this.unsubscribe();
  }

  private closeUpstream(): void {
    this.stopped = true;
    this.abort.abort();
    // An upstream closed while it is still connecting fails with an error and never sends a close event.
    const neverOpened = !this.upstream || this.upstream.readyState === WebSocket.CONNECTING;
    this.upstream?.close();
    if (neverOpened) void this.connecting.then(() => this.settle());
  }

  private async connectUpstream(browserUrl: string): Promise<void> {
    const version = await readVersion(browserUrl, this.abort.signal);
    if (this.stopped) return this.settle();
    const upstream = new WebSocket(version.webSocketDebuggerUrl);
    this.upstream = upstream;
    upstream.onopen = () => {
      for (const text of this.queue) upstream.send(text);
      this.queue = [];
    };
    upstream.onmessage = (event) => this.fromUpstream(String(event.data));
    upstream.onclose = () => {
      this.settle();
      this.stop();
    };
    upstream.onerror = () => this.warn('The renderer closed the connection of a client with an error');
  }

  private fromSocket(chunk: Buffer): void {
    let messages: ReturnType<FrameDecoder['push']>;
    try {
      messages = this.decoder.push(chunk);
    } catch (error) {
      if (!(error instanceof FrameTooLarge)) throw error;
      this.socket.end(encodeFrame(OPCODE.close, closeCode(1009)));
      this.closeUpstream();
      return;
    }
    for (const message of messages) {
      if (message.type === 'text') this.fromClientText(message.data.toString());
      else if (message.type === 'ping') this.socket.write(encodeFrame(OPCODE.pong, message.data));
      else if (message.type === 'close') {
        this.socket.end(encodeFrame(OPCODE.close, message.data));
        this.closeUpstream();
      }
    }
  }

  private fromClientText(text: string): void {
    const parsed = parseMessage(text);
    if (!parsed) {
      this.socket.end(encodeFrame(OPCODE.close, closeCode(1007)));
      this.closeUpstream();
      return;
    }
    const outcome = fromClient(parsed, this.scope);
    for (const message of outcome.upstream) this.sendUpstream(JSON.stringify(message));
    if (outcome.reply) this.socket.write(encodeFrame(OPCODE.text, JSON.stringify(outcome.reply)));
  }

  private sendUpstream(text: string): void {
    if (this.upstream?.readyState === WebSocket.OPEN) this.upstream.send(text);
    else this.queue.push(text);
  }

  private fromUpstream(text: string): void {
    const parsed = parseMessage(text);
    const message = parsed ? fromBrowser(parsed, this.scope) : null;
    this.writeToClient(takeReleased(this.scope));
    if (message) this.writeToClient([message]);
    this.sendOwed();
    this.owners.announce();
  }

  /** The other connections' changes may have settled the owner of what this connection holds. */
  private flush(): void {
    if (this.stopped) return;
    this.writeToClient(takeReleased(this.scope));
    this.sendOwed();
  }

  private writeToClient(messages: CdpMessage[]): void {
    for (const message of messages) this.socket.write(encodeFrame(OPCODE.text, JSON.stringify(message)));
  }

  private sendOwed(): void {
    for (const owed of takeUpstream(this.scope)) this.sendUpstream(JSON.stringify(owed));
  }
}

export interface CdpRelayRequest {
  /** The renderer's browser: its /json/version names the endpoint. */
  browserUrl: string;
  /** The browser context the clients of this relay work in; each sees only its own targets in it. */
  contextId: string;
  /** The one remote address that may connect. */
  allowFrom: string;
}

/** The listening side of a relay of one browser context: each connection sees the targets of its own in that context. */
export class RelayListener {
  private readonly owners = new TargetOwners();
  private readonly connections = new Set<RelayConnection>();
  /** The version reads that answer a client's GET, each with its end. */
  private readonly versionReads = new Map<AbortController, Promise<void>>();
  private server: Server = createServer();
  private port = 0;

  constructor(
    private readonly request: CdpRelayRequest,
    private readonly warn: (text: string) => void,
  ) {}

  listen(): Promise<number> {
    this.server.on('request', (req, res) => this.answerHttp(req, res));
    this.server.on('upgrade', (req, socket: Duplex, head: Buffer) => this.upgrade(req, socket, head));
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '0.0.0.0', () => {
        const address = this.server.address();
        this.port = typeof address === 'object' && address ? address.port : 0;
        resolve(this.port);
      });
    });
  }

  async close(): Promise<void> {
    const closing = [...this.connections].map((connection) => connection.closed);
    for (const connection of this.connections) connection.stop();
    this.connections.clear();
    for (const read of this.versionReads.keys()) read.abort();
    await Promise.all([...closing, ...this.versionReads.values()]);
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private isAllowed(remoteAddress: string | undefined): boolean {
    return remoteAddress?.replace(/^::ffff:/, '') === this.request.allowFrom;
  }

  private answerHttp(req: IncomingMessage, res: ServerResponse): void {
    if (!this.isAllowed(req.socket.remoteAddress)) {
      res.writeHead(403).end();
      return;
    }
    const path = (req.url ?? '').split('?')[0];
    if (path !== '/json/version' && path !== '/json/version/') {
      res.writeHead(404).end();
      return;
    }
    const read = new AbortController();
    const answered = readVersion(this.request.browserUrl, read.signal)
      .then((version) => {
        if (read.signal.aborted) return;
        const id = version.webSocketDebuggerUrl.slice(version.webSocketDebuggerUrl.lastIndexOf('/') + 1);
        const host = req.headers.host ?? `${RENDER_SERVER_ADDRESS}:${this.port}`;
        const body = JSON.stringify({ ...version, webSocketDebuggerUrl: `ws://${host}${BROWSER_PATH}${id}` });
        res.writeHead(200, { 'content-type': 'application/json' }).end(body);
      })
      .catch((error: unknown) => {
        if (read.signal.aborted) return;
        this.warn(`/json/version failed: ${error instanceof Error ? error.message : String(error)}`);
        res.writeHead(502).end();
      })
      .finally(() => this.versionReads.delete(read));
    this.versionReads.set(read, answered);
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const key = req.headers['sec-websocket-key'];
    if (!this.isAllowed(req.socket.remoteAddress)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    if (typeof key !== 'string' || !(req.url ?? '').startsWith(BROWSER_PATH)) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
    );
    if (head.length > 0) socket.unshift(head);
    const connection = new RelayConnection(
      socket,
      this.request.browserUrl,
      this.request.contextId,
      this.owners,
      this.warn,
    );
    this.connections.add(connection);
    connection.closed.then(
      () => this.connections.delete(connection),
      () => undefined,
    );
  }
}
