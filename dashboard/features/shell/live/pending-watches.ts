import type { WatchAck } from '@contract/views/live';
import type { RunsQuery } from '@contract/views/run-list';
import { keyOf, runsQueryKey } from './held-watches';

/** The names the server pushes and no page watches: a message of these asks for nothing and is never counted. */
const PUSH_ONLY = ['events', 'command'];

/** The id of the read a query or an answer stands for: a run list query, a step query, a run key, or else the name. */
function idOf(name: string, query: unknown): string {
  if (name === 'runs') {
    return runsQueryKey(query as RunsQuery);
  }
  if (name === 'step') {
    return keyOf('step', query);
  }
  return name === 'watch' ? (query as string) : name;
}

/** The id and query of each read a message asks for: none for a null message (an unwatch) or an empty list, one per query of a list name. */
function askedQueries(name: string, message: unknown): [string, unknown][] {
  if (message === null || PUSH_ONLY.includes(name)) {
    return [];
  }
  if (name === 'runs' || name === 'step') {
    return (message as unknown[]).map((query) => [idOf(name, query), query]);
  }
  return [[idOf(name, message), message]];
}

/**
 * Whether an answer belongs to a query: a string query is the answer or its key;
 * an object query agrees with the answer on every field the answer carries (an answer may leave fields out, such as the tz).
 */
function answersQuery(query: unknown, payload: unknown): boolean {
  if (typeof query === 'string') {
    return (
      payload === query ||
      (typeof payload === 'object' && payload !== null && 'key' in payload && payload.key === query)
    );
  }
  if (typeof query !== 'object' || query === null || typeof payload !== 'object' || payload === null) {
    return false;
  }
  return Object.entries(query).every(
    ([field, value]) =>
      !Object.hasOwn(payload, field) ||
      JSON.stringify(value) === JSON.stringify((payload as Record<string, unknown>)[field]),
  );
}

/**
 * The watch messages the client sent and the server has not answered yet, counted by id per message name.
 * An emit is cleared by an answer that matches its query, or by its acknowledgement,
 * in both cases only while it is still the latest emit of its id.
 */
export class PendingWatches {
  private readonly asked = new Map<string, Map<string, { token: number; query: unknown }>>();
  private latest = 0;

  constructor(private readonly report: (count: number) => void) {}

  /**
   * Counts what a message asks for from now on, and returns the callback of its acknowledgement;
   * undefined when the message asks for nothing. A message replaces the ids of its name it no longer holds.
   */
  ask(name: string, message: unknown): ((ack: WatchAck) => void) | undefined {
    const queries = askedQueries(name, message);
    const ids = queries.map(([id]) => id);
    const held = this.asked.get(name) ?? new Map<string, { token: number; query: unknown }>();
    this.asked.set(name, held);
    for (const id of [...held.keys()]) {
      if (!ids.includes(id)) {
        held.delete(id);
      }
    }
    const token = ++this.latest;
    for (const [id, query] of queries) {
      held.set(id, { token, query });
    }
    this.changed();
    return ids.length === 0 ? undefined : () => this.acknowledge(name, ids, token);
  }

  /** An answer clears the id it answers only when it matches the query of that id's latest emit; the answer to a replaced emit changes nothing. */
  answer(name: string, payload: unknown): void {
    const held = this.asked.get(name);
    const id = idOf(name, payload);
    const latest = held?.get(id);
    if (latest !== undefined && answersQuery(latest.query, payload)) {
      held?.delete(id);
      this.changed();
    }
  }

  clear(): void {
    this.asked.clear();
    this.changed();
  }

  /** Clears the ids an emit asked for, unless a later emit asked for them again: a late acknowledgement changes nothing. */
  private acknowledge(name: string, ids: string[], token: number): void {
    const held = this.asked.get(name);
    for (const id of ids) {
      if (held?.get(id)?.token === token) {
        held.delete(id);
      }
    }
    this.changed();
  }

  private changed(): void {
    let count = 0;
    for (const held of this.asked.values()) {
      count += held.size;
    }
    this.report(count);
  }
}
