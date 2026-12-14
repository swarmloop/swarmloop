import { describe, expect, it } from 'vitest';
import { CdpTraffic } from './cdp-traffic.spec-helpers';
import type { Phases } from './phase-lines.spec-helpers';
import { tracedTransport, type CdpSocket } from './cdp-transport.spec-helpers';

/** A socket of the browser: what it was sent, and what a test makes it deliver or end. */
class FakeSocket implements CdpSocket {
  readonly sent: string[] = [];
  closed = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
  }
}

/** Resolves after the turn in which the messages handed on by setImmediate are handled. */
function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('tracedTransport', () => {
  it("passes Playwright's commands to the browser's socket as text, and shows them to the traffic as sent", () => {
    const socket = new FakeSocket();
    const traffic = new CdpTraffic();
    const phases: Phases = {};
    traffic.watchNavigation(phases, performance.now());
    tracedTransport(socket, traffic).send({ id: 1, method: 'Page.navigate', sessionId: 'S' });
    expect(socket.sent).toEqual(['{"id":1,"method":"Page.navigate","sessionId":"S"}']);
    expect(phases.browserNavigation?.sentMs).toBeDefined();
  });

  it("passes the browser's messages to Playwright as objects, and shows them to the traffic as received", async () => {
    const socket = new FakeSocket();
    const traffic = new CdpTraffic();
    const phases: Phases = {};
    traffic.watchNavigation(phases, performance.now());
    const transport = tracedTransport(socket, traffic);
    const delivered: object[] = [];
    transport.onmessage = (message) => delivered.push(message);
    transport.send({ id: 1, method: 'Page.navigate', sessionId: 'S' });
    socket.onmessage?.({ data: '{"id":1,"sessionId":"S","result":{}}' } as MessageEvent);
    await turn();
    expect(delivered).toEqual([{ id: 1, sessionId: 'S', result: {} }]);
    expect(phases.browserNavigation?.answeredMs).toBeDefined();
  });

  it('hands each message to Playwright in a turn of its own, so what it awaits runs before the next one', async () => {
    const socket = new FakeSocket();
    const transport = tracedTransport(socket, new CdpTraffic());
    const handled: string[] = [];
    transport.onmessage = (message) => {
      const { id } = message as { id: number };
      handled.push(`message ${id}`);
      void Promise.resolve().then(() => handled.push(`continuation of ${id}`));
    };
    socket.onmessage?.({ data: '{"id":1}' } as MessageEvent);
    socket.onmessage?.({ data: '{"id":2}' } as MessageEvent);
    expect(handled).toEqual([]);
    await turn();
    expect(handled).toEqual(['message 1', 'continuation of 1', 'message 2', 'continuation of 2']);
  });

  it("ends the connection, and not the process, for a message that is not JSON or that Playwright's handler fails on", async () => {
    const socket = new FakeSocket();
    const transport = tracedTransport(socket, new CdpTraffic());
    socket.onmessage?.({ data: 'not json' } as MessageEvent);
    expect(socket.closed).toBe(true);
    socket.closed = false;
    transport.onmessage = () => {
      throw new Error('handler failed');
    };
    socket.onmessage?.({ data: '{"id":1}' } as MessageEvent);
    await turn();
    expect(socket.closed).toBe(true);
  });

  it("closes the browser's socket on close, and tells Playwright when the socket ended", () => {
    const socket = new FakeSocket();
    const transport = tracedTransport(socket, new CdpTraffic());
    let ended = false;
    transport.onclose = () => (ended = true);
    transport.close();
    socket.onclose?.({} as CloseEvent);
    expect(socket.closed).toBe(true);
    expect(ended).toBe(true);
  });
});
