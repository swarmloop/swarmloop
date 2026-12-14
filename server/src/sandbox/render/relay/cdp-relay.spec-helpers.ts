import { readdirSync, readFileSync } from 'fs';
import { request as httpRequest, createServer, type IncomingMessage, type Server } from 'http';
import { join } from 'path';
import type { Duplex } from 'stream';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { Worker } from 'worker_threads';
import type { CdpRelayRequest } from './listener';
import { acceptKey, encodeFrame, FrameDecoder, OPCODE } from './ws-frames';
import { clientFrame } from './ws-frames.spec-helpers';

type Json = Record<string, unknown>;

/**
 * A reply goes to the connection of the message; a function makes an event for each open connection, by the order they
 * opened, and returns undefined for a connection that is not sent it.
 */
export type Reply = Json | ((connection: number) => Json | undefined);

/** A fake renderer: /json/version, and a browser endpoint that records what it is sent. */
export class FakeBrowser {
  readonly received: Json[] = [];
  private readonly sockets = new Set<Duplex>();
  private readonly onDrop: (() => void)[] = [];
  private readonly onReceive: (() => void)[] = [];
  private readonly onUpgrade: (() => void)[] = [];
  private upgrades = 0;
  private stalling = false;
  private holdingVersion = false;
  private versionRequests = 0;
  private readonly versionSockets = new Set<Duplex>();
  private readonly onVersionRequest: (() => void)[] = [];
  private readonly onVersionEnd: (() => void)[] = [];
  private server: Server = createServer();
  private port = 0;

  /** Answers each message, given its sender's position among the open connections; the replies go to the sender. */
  constructor(private readonly respond: (message: Json, connection: number) => Reply[] = () => []) {}

  /** From now on a connection to the browser endpoint is asked for but never answered. */
  stallUpgrades(): void {
    this.stalling = true;
  }

  /** Resolves when a connection to the browser endpoint has been asked for. */
  async upgradeRequested(): Promise<void> {
    while (this.upgrades === 0) {
      await new Promise<void>((resolve) => this.onUpgrade.push(resolve));
    }
  }

  /** From now on a /json/version request is taken but never answered. */
  holdVersion(): void {
    this.holdingVersion = true;
  }

  /** Resolves when a /json/version request has been taken without an answer. */
  async versionRequested(): Promise<void> {
    while (this.versionRequests === 0) {
      await new Promise<void>((resolve) => this.onVersionRequest.push(resolve));
    }
  }

  /** Resolves when the socket of no held /json/version request is open. */
  async versionRequestsEnded(): Promise<void> {
    while (this.versionSockets.size > 0) {
      await new Promise<void>((resolve) => this.onVersionEnd.push(resolve));
    }
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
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
    this.server.on('request', (req, res) => {
      if (this.holdingVersion) {
        this.holdVersionRequest(req.socket);
        return;
      }
      res.end(
        JSON.stringify({
          Browser: 'Fake/1',
          webSocketDebuggerUrl: `ws://127.0.0.1:${this.port}/devtools/browser/abc`,
        }),
      );
    });
    this.server.on('upgrade', (req, socket: Duplex) => this.accept(req, socket));
    return new Promise((resolve) => {
      this.server.listen(0, '127.0.0.1', () => {
        this.port = (this.server.address() as { port: number }).port;
        resolve();
      });
    });
  }

  private holdVersionRequest(socket: Duplex): void {
    this.versionRequests++;
    for (const wake of this.onVersionRequest.splice(0)) wake();
    this.versionSockets.add(socket);
    socket.on('close', () => {
      this.versionSockets.delete(socket);
      for (const wake of this.onVersionEnd.splice(0)) wake();
    });
  }

  private accept(req: IncomingMessage, socket: Duplex): void {
    const key = req.headers['sec-websocket-key'] as string;
    this.upgrades++;
    for (const wake of this.onUpgrade.splice(0)) wake();
    this.sockets.add(socket);
    socket.on('close', () => {
      this.sockets.delete(socket);
      for (const wake of this.onDrop.splice(0)) wake();
    });
    socket.on('error', () => undefined);
    if (this.stalling) return;
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
    );
    const decoder = new FrameDecoder();
    socket.on('data', (chunk: Buffer) => {
      for (const message of decoder.push(chunk)) {
        if (message.type === 'close') socket.end(encodeFrame(OPCODE.close, message.data));
        if (message.type !== 'text') continue;
        const parsed = JSON.parse(message.data.toString()) as Json;
        this.received.push(parsed);
        for (const reply of this.respond(parsed, [...this.sockets].indexOf(socket))) {
          if (typeof reply === 'function') this.broadcast(reply);
          else socket.write(encodeFrame(OPCODE.text, JSON.stringify(reply)));
        }
        for (const wake of this.onReceive.splice(0)) wake();
      }
    });
  }

  private broadcast(event: (connection: number) => Json | undefined): void {
    [...this.sockets].forEach((socket, connection) => {
      const message = event(connection);
      if (message) socket.write(encodeFrame(OPCODE.text, JSON.stringify(message)));
    });
  }

  stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    return new Promise((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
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

  /** Ends the connection from the client's side; resolves when it has closed. */
  close(): Promise<void> {
    this.socket.destroy();
    return this.closed;
  }

  send(message: Json): void {
    this.socket.write(clientFrame(OPCODE.text, Buffer.from(JSON.stringify(message))));
  }

  /** Bytes as they are, for what a well-formed client never sends. */
  sendRaw(bytes: Buffer): void {
    this.socket.write(bytes);
  }

  /** Resolves with the first event of this method that has arrived and that matches. */
  async event(method: string, matches: (message: Json) => boolean = () => true): Promise<Json> {
    for (;;) {
      const found = this.messages.find((message) => message.method === method && matches(message));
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

let threadScript: string | undefined;

/** The script of a relay thread: the relay's sources compiled once for every thread of the spec, and its entry. */
function threadScriptFromSource(): string {
  if (threadScript) return threadScript;
  const compiled: Record<string, string> = {};
  for (const name of readdirSync(__dirname).filter((file) => file.endsWith('.ts') && !file.includes('.spec'))) {
    const path = join(__dirname, name);
    compiled[path] = transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
  }
  threadScript = [
    `const compiled = ${JSON.stringify(compiled)};`,
    `require.extensions['.ts'] = (module, filename) => module._compile(compiled[filename], filename);`,
    `require(${JSON.stringify(join(__dirname, 'thread-entry.ts'))});`,
  ].join('\n');
  return threadScript;
}

/** Starts the relay's thread from the TypeScript source, as the specs run without a build. */
export function startThreadFromSource(request: CdpRelayRequest): Worker {
  return new Worker(threadScriptFromSource(), { eval: true, workerData: request });
}

const ASKER_SCRIPT = `
const { parentPort, workerData } = require('worker_threads');
const { connect } = require('net');
const flag = new Int32Array(workerData.flag);
const text = new Uint8Array(workerData.text);
const socket = connect(workerData.port, '127.0.0.1');
let received = Buffer.alloc(0);
let upgraded = false;
socket.on('connect', () => {
  socket.write(
    'GET /devtools/browser/abc HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n' +
      'Sec-WebSocket-Version: 13\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\n\\r\\n',
  );
});
socket.on('error', () => undefined);
socket.on('data', (chunk) => {
  received = Buffer.concat([received, chunk]);
  if (!upgraded) {
    const end = received.indexOf('\\r\\n\\r\\n');
    if (end < 0) return;
    upgraded = true;
    received = received.subarray(end + 4);
    Atomics.waitAsync(flag, 2, 0).value.then(() => {
      const payload = Buffer.from(JSON.stringify({ id: 1, method: 'Target.getBrowserContexts' }));
      socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | payload.length, 0, 0, 0, 0]), payload]));
    });
    parentPort.postMessage('ready');
  }
  if (received.length >= 2 && received.length >= 2 + received[1]) {
    const reply = received.subarray(2, 2 + received[1]);
    text.set(reply);
    Atomics.store(flag, 1, reply.length);
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
    socket.destroy();
  }
});
`;

/**
 * A client in a thread of its own that opens a connection to the relay, and asks it one command it answers itself when told to.
 * The thread raises a shared flag when the answer arrives, so the calling thread can be blocked and still learn of it.
 * Slots of the flag: 0 the answer has arrived, 1 its length, 2 the command may be sent.
 */
export class ThreadAsker {
  private readonly flag = new Int32Array(new SharedArrayBuffer(12));
  private readonly text = new Uint8Array(new SharedArrayBuffer(1024));
  private readonly worker: Worker;

  constructor(port: number) {
    this.worker = new Worker(ASKER_SCRIPT, {
      eval: true,
      workerData: { port, flag: this.flag.buffer, text: this.text.buffer },
    });
  }

  /** Resolves when the thread has opened its connection to the relay, with the calling thread still free. */
  ready(): Promise<void> {
    return new Promise((resolve) => this.worker.once('message', () => resolve()));
  }

  /**
   * Sends the command, then blocks the calling thread, as a busy server's thread is, until the answer has arrived or the
   * bound has passed. Only one message on a connection that is already open crosses while the thread is blocked.
   */
  askWhileBlocked(boundMs: number): 'answered' | 'timed-out' {
    Atomics.store(this.flag, 2, 1);
    Atomics.notify(this.flag, 2);
    return Atomics.wait(this.flag, 0, 0, boundMs) === 'timed-out' ? 'timed-out' : 'answered';
  }

  answer(): string {
    const length = Atomics.load(this.flag, 1);
    return Buffer.from(this.text.subarray(0, length)).toString();
  }

  async stop(): Promise<void> {
    await this.worker.terminate();
  }
}
