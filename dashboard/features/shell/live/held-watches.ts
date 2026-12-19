import type { ClientToServerEvents, ServerToClientEvents } from '@contract/views/live';

/** The reads a page watches: the server answers each with the parts of its own answer, on the message of the same name. */
export type WatchName = 'step' | 'transcript' | 'readiness' | 'figures' | 'signIn' | 'remote' | 'runs';

/**
 * The messages the bridge hands to listeners by name: the watched reads whose parts arrive on a message of their own
 * (the parts of `runs` come with the run list's messages), and the step events a run page gets in its room.
 */
export type WatchMessageName = Exclude<WatchName, 'runs'> | 'events';

/** The names the bridge listens to, one `socket.on` each. */
export const WATCH_MESSAGES: readonly WatchMessageName[] = [
  'events',
  'step',
  'transcript',
  'readiness',
  'figures',
  'signIn',
  'remote',
];

export type WatchQuery<N extends WatchName> = NonNullable<Parameters<ClientToServerEvents[N]>[0]>;

export type WatchMessage<N extends WatchMessageName> = Parameters<ServerToClientEvents[N]>[0];

type Listener = (message: never) => void;

/** The queries the page watches, by name, and the listeners of each name's messages. */
export class HeldWatches {
  private readonly queries = new Map<WatchName, unknown>();
  private readonly listeners = new Map<WatchMessageName, Set<Listener>>();

  has(name: WatchName): boolean {
    return this.queries.has(name);
  }

  hold(name: WatchName, query: unknown): void {
    this.queries.set(name, query);
  }

  release(name: WatchName): void {
    this.queries.delete(name);
  }

  /** The queries to send again on every connect. */
  held(): Array<[WatchName, unknown]> {
    return [...this.queries];
  }

  listen<N extends WatchMessageName>(name: N, listener: (message: WatchMessage<N>) => void): () => void {
    const set = this.listeners.get(name) ?? new Set<Listener>();
    this.listeners.set(name, set);
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  /** Hands a message to the listeners of its name, one after another in the order they listened. */
  dispatch(name: WatchMessageName, message: unknown): void {
    for (const listener of [...(this.listeners.get(name) ?? [])]) {
      (listener as (message: unknown) => void)(message);
    }
  }
}
