import type { DataSource, EntityManager } from 'typeorm';

/**
 * The runs this server holds: the keys of the runs a drive has taken and not yet let go. The step status writer reads it
 * to keep the current step of a held run reading running through every write. It is kept for each data source, so two
 * databases in one process never share it.
 */
const held = new WeakMap<DataSource, Set<string>>();

function keysOf(connection: DataSource): Set<string> {
  let keys = held.get(connection);
  if (keys === undefined) {
    keys = new Set();
    held.set(connection, keys);
  }
  return keys;
}

/** The server takes the run: from here its current step reads running. */
export function markHeld(connection: DataSource, key: string): void {
  keysOf(connection).add(key);
}

/** The server lets the run go: its current step reads the run's stored status again. */
export function unmarkHeld(connection: DataSource, key: string): void {
  keysOf(connection).delete(key);
}

/** Whether the server holds the run now. */
export function isHeld(manager: EntityManager, key: string): boolean {
  return held.get(manager.connection)?.has(key) ?? false;
}

/** The keys of the runs the server holds now. */
export function heldKeys(manager: EntityManager): string[] {
  return [...(held.get(manager.connection) ?? [])];
}
