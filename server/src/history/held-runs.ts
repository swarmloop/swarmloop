import type { DataSource, EntityManager } from 'typeorm';

/**
 * The runs this server holds are the keys its drive registry holds (pipeline/lifecycle/interrupt/drives.ts), told to the
 * step status writer through a source, so the keys live once. A run whose let-go is being written is no longer held,
 * so a write that meets it meanwhile does not put running back. It is kept for each data source, so two databases in
 * one process never share it.
 */
interface Holds {
  source: () => readonly string[];
  readonly letting: Set<string>;
}

const holds = new WeakMap<DataSource, Holds>();

function holdsOf(connection: DataSource): Holds {
  let found = holds.get(connection);
  if (found === undefined) {
    found = { source: () => [], letting: new Set() };
    holds.set(connection, found);
  }
  return found;
}

/** Registers where the keys of the runs the server holds come from. */
export function heldBy(connection: DataSource, source: () => readonly string[]): void {
  holdsOf(connection).source = source;
}

/** Runs a write of the let-go of a run: while it runs, the run counts as not held. */
export async function whileLettingGo<T>(connection: DataSource, key: string, write: () => Promise<T>): Promise<T> {
  const { letting } = holdsOf(connection);
  letting.add(key);
  try {
    return await write();
  } finally {
    letting.delete(key);
  }
}

/** The keys of the runs the server holds now. */
export function heldKeys(manager: EntityManager): string[] {
  const found = holds.get(manager.connection);
  return found === undefined ? [] : found.source().filter((key) => !found.letting.has(key));
}

/** Whether the server holds the run now. */
export function isHeld(manager: EntityManager, key: string): boolean {
  return heldKeys(manager).includes(key);
}
