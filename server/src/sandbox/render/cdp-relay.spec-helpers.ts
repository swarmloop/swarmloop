import { request as httpRequest, createServer, type IncomingMessage, type Server } from 'http';
import type { AddressInfo } from 'net';
import type { Duplex } from 'stream';
import { acceptKey, encodeFrame, FrameDecoder, OPCODE } from './ws-frames';
import { clientFrame } from './ws-frames.spec-helpers';

type Json = Record<string, unknown>;

/** A reply goes to the connection of the message; a function makes an event for each open connection, by the order they opened. */
export type Reply = Json | ((connection: number) => Json);

/** A fake renderer: /json/version, and a browser endpoint that records what it is sent. */
export class FakeBrowser {
  readonly received: Json[] = [];
  private readonly sockets = new Set<Duplex>();
  private readonly onDrop: (() => void)[] = [];
  private readonly onReceive: (() => void)[] = [];
  private server: Server = createServer();

  /** Answers each message; the replies are sent to the connection it came from. */
  constructor(private readonly respond: (message: Json) => Reply[] = () => []) {}

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** Resolves when no connection to the browser endpoint is open. */
  async noConnections(): Promise<void> {
    while (this.sockets.size > 0) {
      await new Promise<void>((resolve) => this.onDrop.push(resolve));
    }
  }

  /** Resolves with the first message the browser received that matches. */
  async receivedMatching(matches: (message: Json) => boolean): Promise<Json> {
    for (;;) {
      const found = this.received.find(matches);
      if (found) return found;
      await new Promise<void>((resolve) => this.onReceive.push(resolve));
    }
  }

  start(): Promise<void> {
    this.server.on('request', (_req, res) => {
      const port = (this.server.address() as AddressInfo).port;
      res.end(
        JSON.stringify({ Browser: 'Fake/1', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/abc` }),
      );
    });
    this.server.on('upgrade', (req, socket: Duplex) => this.accept(req, socket));
    return new Promise((resolve) => this.server.listen(0, '127.0.0.1', resolve));
  }

  private accept(req: IncomingMessage, socket: Duplex): void {
    const key = req.headers['sec-websocket-key'] as string;
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
    );
    this.sockets.add(socket);
    socket.on('close', () => {
      this.sockets.delete(socket);
      for (const wake of this.onDrop.splice(0)) wake();
    });
    socket.on('error', () => undefined);
    const decoder = new FrameDecoder();
    socket.on('data', (chunk: Buffer) => {
      for (const message of decoder.push(chunk)) {
        if (message.type === 'close') socket.end(encodeFrame(OPCODE.close, message.data));
        if (message.type !== 'text') continue;
        const parsed = JSON.parse(message.data.toString()) as Json;
        this.received.push(parsed);
        for (const reply of this.respond(parsed)) {
          if (typeof reply === 'function') this.broadcast(reply);
          else socket.write(encodeFrame(OPCODE.text, JSON.stringify(reply)));
        }
        for (const wake of this.onReceive.splice(0)) wake();
      }
    });
  }

  private broadcast(event: (connection: number) => Json): void {
    [...this.sockets].forEach((socket, connection) => {
      socket.write(encodeFrame(OPCODE.text, JSON.stringify(event(connection))));
    });
  }

  stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    return new Promise((resolve) => {
      this.server.close(() => resolve());
    });
  }
}

/** A WebSocket client that does the handshake by hand and collects what it is sent. */
export class TestClient {
  readonly messages: Json[] = [];
  readonly closed: Promise<void>;
  private waiters: (() => void)[] = [];

  private constructor(private readonly socket: Duplex) {
    const decoder = new FrameDecoder();
    this.closed = new Promise((resolve) => socket.on('close', () => resolve()));
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      for (const message of decoder.push(chunk)) {
        if (message.type === 'text') this.messages.push(JSON.parse(message.data.toString()) as Json);
      }
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  /** The status of a refused upgrade, or the connected client. */
  static connect(port: number, headers: Record<string, string> = {}): Promise<TestClient | number> {
    return new Promise((resolve, reject) => {
      const req = httpRequest({
        host: '127.0.0.1',
        port,
        path: '/devtools/browser/abc',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          ...headers,
        },
      });
      req.on('upgrade', (_res, socket) => resolve(new TestClient(socket)));
      req.on('response', (res) => resolve(res.statusCode ?? 0));
      req.on('error', reject);
      req.end();
    });
  }

  send(message: Json): void {
    this.socket.write(clientFrame(OPCODE.text, Buffer.from(JSON.stringify(message))));
  }

  /** Bytes as they are, for what a well-formed client never sends. */
  sendRaw(bytes: Buffer): void {
    this.socket.write(bytes);
  }

  /** Resolves with the first event of this method that has arrived. */
  async event(method: string): Promise<Json> {
    for (;;) {
      const found = this.messages.find((message) => message.method === method);
      if (found) return found;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  /** Resolves when a message with this id has arrived. */
  async reply(id: number): Promise<Json> {
    for (;;) {
      const found = this.messages.find((message) => message.id === id);
      if (found) return found;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }
}

/** The body of a plain GET. */
export function get(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}
