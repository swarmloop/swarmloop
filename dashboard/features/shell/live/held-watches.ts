import type { ClientToServerEvents, ServerToClientEvents } from '@contract/views/live';
import type { RunsQuery } from '@contract/views/run-list';

/** The reads a page watches: the server answers each with the parts of its own answer, on the message of the same name. */
export type WatchName =
  'step' | 'transcript' | 'conversation' | 'brief' | 'readiness' | 'figures' | 'signIn' | 'remote' | 'runs' | 'checks';

/**
 * The messages the bridge hands to listeners by name: the watched reads whose parts arrive on a message of their own
 * (the parts of `runs` go to the bridge's rows of each query), and the step events a run page gets in its room
 * and the end of a command, which its actor gets with no watch message.
 */
export type WatchMessageName = Exclude<WatchName, 'runs'> | 'events' | 'command';

/** The names the bridge listens to, one `socket.on` each. */
export const WATCH_MESSAGES: readonly WatchMessageName[] = [
  'events',
  'command',
  'step',
  'transcript',
  'conversation',
  'brief',
  'readiness',
  'figures',
  'signIn',
  'remote',
  'checks',
];

/** The query of one watch: for a name whose client message lists queries (`runs`, `step`) one of them, else the query itself. */
export type WatchQuery<N extends WatchName> = N extends 'runs' | 'step'
  ? Parameters<ClientToServerEvents[N]>[0][number]
  : NonNullable<Parameters<ClientToServerEvents[N]>[0]>;

export type WatchMessage<N extends WatchMessageName> = Parameters<ServerToClientEvents[N]>[0];

type Listener = (message: never) => void;

/** The names whose client message lists every query the page shows; every other name holds one query. */
const LIST_NAMES: readonly WatchName[] = ['runs', 'step'];

/** One text for a run list query, whichever way its fields are ordered or left out. */
export function runsQueryKey(query: RunsQuery): string {
  const { part, q, cursor, backlog, outcome, ended, parent } = query;
  return JSON.stringify([part, q, cursor, backlog, outcome, ended, parent]);
}

export function keyOf(name: WatchName, query: unknown): string {
  if (name === 'runs') {
    return runsQueryKey(query as RunsQuery);
  }
  if (name === 'step') {
    const { key, step } = query as WatchQuery<'step'>;
    return JSON.stringify([key, step]);
  }
  return JSON.stringify(query);
}

/** One held query and the pages that hold it. */
interface Held {
  query: unknown;
  holders: number;
}

/** The queries the page watches, by name, and the listeners of each name's messages. */
export class HeldWatches {
  private readonly queries = new Map<WatchName, Map<string, Held>>();
  private readonly listeners = new Map<WatchMessageName, Set<Listener>>();

  has(name: WatchName): boolean {
    return this.queries.has(name);
  }

  /** True when the query is one of those held for the name. */
  holds(name: WatchName, query: unknown): boolean {
    return this.queries.get(name)?.has(keyOf(name, query)) ?? false;
  }

  /** Holds a query for one more page; true when the message of the name changes, false when the same query is held already. */
  hold(name: WatchName, query: unknown): boolean {
    const key = keyOf(name, query);
    const held = this.queries.get(name) ?? new Map<string, Held>();
    const own = held.get(key);
    if (own) {
      own.holders += 1;
      return false;
    }
    // A name that lists queries adds this one to the union; every other name replaces the query it held.
    const next = LIST_NAMES.includes(name) ? held : new Map<string, Held>();
    next.set(key, { query, holders: 1 });
    this.queries.set(name, next);
    return true;
  }

  /** Lets one page go; true when no page holds the query any more and the message of the name changes. */
  release(name: WatchName, query: unknown): boolean {
    const held = this.queries.get(name);
    const own = held?.get(keyOf(name, query));
    if (!held || !own) {
      return false;
    }
    own.holders -= 1;
    if (own.holders > 0) {
      return false;
    }
    held.delete(keyOf(name, query));
    if (held.size === 0) {
      this.queries.delete(name);
    }
    return true;
  }

  /** What the client message of a name carries now: every held query for a name that lists them (none is an empty list), else the one query or null. */
  message(name: WatchName): unknown {
    const held = [...(this.queries.get(name)?.values() ?? [])].map((own) => own.query);
    return LIST_NAMES.includes(name) ? held : (held[0] ?? null);
  }

  /** The messages to send again on every connect. */
  held(): Array<[WatchName, unknown]> {
    return [...this.queries.keys()].map((name) => [name, this.message(name)]);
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
