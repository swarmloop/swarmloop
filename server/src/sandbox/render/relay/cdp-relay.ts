import { Logger } from '@nestjs/common';
import { join } from 'path';
import { Worker } from 'worker_threads';
import { RENDER_SERVER_ADDRESS, type CdpRelayRequest } from './listener';
import type { ThreadCommand, ThreadMessage } from './thread-entry';

const logger = new Logger('CdpRelay');

/** Starts the thread that runs the relay's listener: the compiled entry next to this file. */
function startThread(request: CdpRelayRequest): Worker {
  return new Worker(join(__dirname, 'thread-entry.js'), { workerData: request });
}

/** What the server holds of a relay thread: when it listens, and the end of its close. */
class RelayThread {
  private readonly exited: Promise<void>;
  private readonly closed: Promise<void>;
  /** Resolves with the port the thread listens on; rejects with why it could not. */
  readonly listening: Promise<number>;

  constructor(private readonly thread: Worker) {
    this.exited = new Promise((resolve) => thread.once('exit', () => resolve()));
    let settleClosed: () => void = () => undefined;
    this.closed = new Promise((resolve) => (settleClosed = resolve));
    this.listening = new Promise((resolve, reject) => {
      thread.on('message', (message: ThreadMessage) => {
        if (message.kind === 'warn') logger.warn(message.text);
        else if (message.kind === 'listening') resolve(message.port);
        else if (message.kind === 'closed') settleClosed();
        else this.end(new Error(message.message), reject);
      });
      thread.on('error', (error: Error) => {
        logger.warn(`The relay thread failed: ${error.message}`);
        reject(error);
      });
      thread.once('exit', () => reject(new Error('The relay thread ended before it listened')));
    });
  }

  /** Ends the thread, then tells why. */
  private end(error: Error, reject: (error: Error) => void): void {
    this.thread.terminate().then(
      () => reject(error),
      () => reject(error),
    );
  }

  /** Asks the thread to close its connections and server; the thread has ended when this returns. */
  async close(): Promise<void> {
    const command: ThreadCommand = { kind: 'close' };
    this.thread.postMessage(command);
    await Promise.race([this.closed, this.exited]);
    await this.thread.terminate();
    await this.exited;
  }
}

/**
 * A listening relay of one browser context. Each connection sees the targets of its own in that context.
 * It runs in a thread of its own, so no message of a client waits for the server's main thread.
 * It answers with the address `host:port` on the render network.
 */
export class CdpRelay {
  static async open(
    request: CdpRelayRequest,
    start: (request: CdpRelayRequest) => Worker = startThread,
  ): Promise<{ target: string; close(): Promise<void> }> {
    const relay = new RelayThread(start(request));
    const port = await relay.listening;
    return { target: `${RENDER_SERVER_ADDRESS}:${port}`, close: () => relay.close() };
  }
}
