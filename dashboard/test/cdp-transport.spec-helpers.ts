import { get } from 'node:http';
import type { CdpMessage, CdpTraffic } from './cdp-traffic.spec-helpers';

/** What Playwright's connectOverCDP takes in place of an address: it sends and receives the CDP messages itself. */
export interface CdpTransport {
  send(message: object): void;
  close(): void;
  onmessage?: (message: object) => void;
  onclose?: (reason?: string) => void;
}

/** The part of a WebSocket the transport uses. */
export type CdpSocket = Pick<WebSocket, 'send' | 'close' | 'onmessage' | 'onclose'>;

/** Passes every CDP message between Playwright and the browser's socket on, and notes it in the traffic. */
export function tracedTransport(socket: CdpSocket, traffic: CdpTraffic): CdpTransport {
  const transport: CdpTransport = {
    send: (message) => {
      traffic.note('sent', message);
      socket.send(JSON.stringify(message));
    },
    close: () => socket.close(),
  };
  // A message that is not JSON, or that Playwright's handler fails on, ends the connection, as Playwright's own transport
  // does, and does not end the worker's process.
  socket.onmessage = (event) => {
    let message: CdpMessage;
    try {
      message = JSON.parse(String(event.data)) as CdpMessage;
    } catch {
      socket.close();
      return;
    }
    traffic.note('received', message);
    // Each message in a turn of its own, as Playwright's own transport hands them on: the messages of one read of the
    // socket are otherwise handled back to back, before the continuations of the one before can run.
    setImmediate(() => {
      try {
        transport.onmessage?.(message);
      } catch {
        socket.close();
      }
    });
  };
  socket.onclose = () => transport.onclose?.();
  return transport;
}

/** The body of a GET, or an error that names the address and the status. */
function read(url: URL): Promise<string> {
  return new Promise((resolve, reject) => {
    get(url, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () =>
        response.statusCode === 200
          ? resolve(body)
          : reject(new Error(`Unexpected status ${response.statusCode} when connecting to ${url.href}.`)),
      );
    }).on('error', reject);
  });
}

/** Opens the browser endpoint that the CDP address names, as Playwright does for an address, and traces its messages. */
export async function openTracedTransport(cdpUrl: string, traffic: CdpTraffic): Promise<CdpTransport> {
  const versionUrl = new URL('json/version/', cdpUrl.endsWith('/') ? cdpUrl : `${cdpUrl}/`);
  const { webSocketDebuggerUrl } = JSON.parse(await read(versionUrl)) as { webSocketDebuggerUrl: string };
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error(`The browser's endpoint ${webSocketDebuggerUrl} could not be opened.`));
  });
  return tracedTransport(socket, traffic);
}
