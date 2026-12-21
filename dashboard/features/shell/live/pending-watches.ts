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

/** The ids a message asks for: none for a null message (an unwatch) or an empty list, one per query of a list name. */
function askedIds(name: string, message: unknown): string[] {
  if (message === null || PUSH_ONLY.includes(name)) {
    return [];
  }
  if (name === 'runs' || name === 'step') {
    return (message as unknown[]).map((query) => idOf(name, query));
  }
  return [idOf(name, message)];
}

/**
 * The watch messages the client sent and the server has not answered yet, counted by id per message name.
 * An emit is cleared by its answer, or by its acknowledgement while it is still the latest emit of its id.
 */
export class PendingWatches {
  private readonly asked = new Map<string, Map<string, number>>();
  private latest = 0;

  constructor(private readonly report: (count: number) => void) {}

  /**
   * Counts what a message asks for from now on, and returns the callback of its acknowledgement;
   * undefined when the message asks for nothing. A message replaces the ids of its name it no longer holds.
   */
  ask(name: string, message: unknown): ((ack: WatchAck) => void) | undefined {
    const ids = askedIds(name, message);
    const held = this.asked.get(name) ?? new Map<string, number>();
    this.asked.set(name, held);
    for (const id of [...held.keys()]) {
      if (!ids.includes(id)) {
        held.delete(id);
      }
    }
    const token = ++this.latest;
    for (const id of ids) {
      held.set(id, token);
    }
    this.changed();
    return ids.length === 0 ? undefined : () => this.acknowledge(name, ids, token);
  }

  /** An answer clears the id it answers: the run list query it echoes, the step, the run of a flow, or the name. */
  answer(name: string, payload: unknown): void {
    if (this.asked.get(name)?.delete(idOf(name, payload))) {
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
      if (held?.get(id) === token) {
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
