import { EventEmitter } from 'node:events';
import { vi } from 'vitest';

/** Records what the client sends. Tests assert on this recorder, not on the method, to avoid unbound-method. */
export const emitted = vi.fn();

/** The acknowledgements the client asked for, in the order it asked: the callback of each watch that has one. */
const acks: Array<{ event: string; ack: (answer: unknown) => void }> = [];

/**
 * The socket.io-client members the dashboard uses. `emit` records what the client sends, without its trailing
 * acknowledgement callback, and keeps that callback for `acknowledge`.
 */
export const fakeSocket = Object.assign(new EventEmitter(), {
  connected: false,
  emit(event: string, ...args: unknown[]): void {
    const last = args.at(-1);
    if (typeof last === 'function') {
      acks.push({ event, ack: last as (answer: unknown) => void });
      args.pop();
    }
    emitted(event, ...args);
  },
});

/** Delivers a server event to the listeners the code registered with `on`. */
export function receive(event: string, ...args: unknown[]): void {
  EventEmitter.prototype.emit.call(fakeSocket, event, ...args);
}

/** Acknowledges the latest watch of an event the client asked for, as the server does; `answered` says a part was sent. */
export function acknowledge(event: string, answer = { answered: true }): void {
  acks.findLast((entry) => entry.event === event)?.ack(answer);
}

export function fakeLive(): { liveSocket: () => typeof fakeSocket } {
  return { liveSocket: () => fakeSocket };
}

export function resetFakeSocket(): void {
  fakeSocket.removeAllListeners();
  fakeSocket.connected = false;
  acks.length = 0;
  emitted.mockClear();
}
