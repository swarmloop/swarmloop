import { handPlaces } from '../backlog/scheduling/tick/place-turns';

/** One ready thing that wants a place: a backlog task (order 0) or a part of an epic (its index in the plan). */
export interface PlaceEntry {
  id: string;
  /** The position of the task in its backlog; a part has the position of its epic. */
  position: number;
  order: number;
  /** A person asked to run it now. */
  runNow: boolean;
}

/** What one source offers: its ready entries, and the turn they stand in. */
export interface PlaceOffer {
  /** `backlog:<id>` for a backlog's tasks, `epic:<run key>` for an epic's parts. */
  source: string;
  /** `backlog:<id>`, or `epic:<run key>` for an epic outside a backlog. */
  turn: string;
  entries: PlaceEntry[];
}

/** An entry of the line with the source that offered it. */
export interface LineEntry {
  source: string;
  entry: PlaceEntry;
}

const EPIC_PREFIX = 'epic:';

export function epicSource(key: string): string {
  return `${EPIC_PREFIX}${key}`;
}

export function backlogTurn(id: number): string {
  return `backlog:${id}`;
}

/** The run key of an epic source, or null for any other source. */
export function epicKeyOf(source: string): string | null {
  return source.startsWith(EPIC_PREFIX) ? source.slice(EPIC_PREFIX.length) : null;
}

/** A run-now entry first, then by position, then by order, as parts stand in the order of their plan. */
export function orderEntries<T extends PlaceEntry>(entries: readonly T[]): T[] {
  return [...entries].sort(
    (left, right) =>
      Number(right.runNow) - Number(left.runNow) || left.position - right.position || left.order - right.order,
  );
}

/**
 * Hands `free` places over the turns: each turn's line is ordered, and the places go one at a time to the turns in
 * order of their names, from the one after `after`. Returns what each source took and the turn served last, or
 * `after` when none was served.
 */
export function handOverTurns(
  turns: ReadonlyMap<string, readonly LineEntry[]>,
  after: string | null,
  free: number,
): { chosen: Map<string, PlaceEntry[]>; last: string | null } {
  const names = [...turns.keys()].sort();
  const queues = new Map(
    names.map((name, index) => [
      index,
      orderEntries((turns.get(name) ?? []).map((line) => ({ ...line.entry, source: line.source }))),
    ]),
  );
  const served = handPlaces(queues, [...queues.keys()], turnBefore(names, after), free);
  const chosen = new Map<string, PlaceEntry[]>();
  for (const queue of served.chosen.values()) {
    for (const { source, ...entry } of queue) chosen.set(source, [...(chosen.get(source) ?? []), entry]);
  }
  const last = chosen.size === 0 || served.last === null ? after : (names[served.last] ?? after);
  return { chosen, last };
}

/** The index of the last turn that stands at or before `after` in the sorted names, so a turn that went does not restart the rotation. */
function turnBefore(names: readonly string[], after: string | null): number | null {
  if (after === null) return null;
  const index = names.filter((name) => name <= after).length - 1;
  return index < 0 ? null : index;
}
