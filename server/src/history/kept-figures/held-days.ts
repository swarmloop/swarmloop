import type { DataSource } from 'typeorm';

const MINUTE_MS = 60_000;

/** The local day (`YYYY-MM-DD`) of an instant for a viewer whose offset is `tzOffset` minutes, the sign of `localHour`. */
export function localDayOf(ms: number, tzOffset: number): string {
  return new Date(ms - tzOffset * MINUTE_MS).toISOString().slice(0, 10);
}

/**
 * A copy of the ended local days of `figure_quarters`, for each viewer's offset: the rows of a day, held after one read
 * and dropped when a write touches a quarter in the day. A day with no row is held as an empty list.
 */
export class HeldDays<Row> {
  private readonly offsets = new Map<number, Map<string, readonly Row[]>>();
  private dropCount = 0;
  /** The earliest quarter's instant: undefined when not held, null when held and there is no quarter. */
  private earliestAt: string | null | undefined;

  /** How many drops happened; a read compares it before and after its statement. */
  get drops(): number {
    return this.dropCount;
  }

  /** The rows of the held days among `days`, in order, and the days that are not held. */
  held(tzOffset: number, days: readonly string[]): { rows: Row[]; missing: string[] } {
    const held = this.offsets.get(tzOffset);
    const rows: Row[] = [];
    const missing: string[] = [];
    for (const day of days) {
      const found = held?.get(day);
      if (found) rows.push(...found);
      else missing.push(day);
    }
    return { rows, missing };
  }

  /** Holds every given day, an empty one too, unless a drop happened since `dropsAtStart`. */
  hold(tzOffset: number, byDay: ReadonlyMap<string, readonly Row[]>, dropsAtStart: number): void {
    if (dropsAtStart !== this.dropCount) return;
    const held = this.offsets.get(tzOffset) ?? new Map<string, readonly Row[]>();
    for (const [day, rows] of byDay) held.set(day, rows);
    this.offsets.set(tzOffset, held);
  }

  /** Drops the day of a quarter in every offset held, and forgets the earliest quarter when this one is not after it. */
  drop(quarterAt: string): void {
    const ms = Date.parse(quarterAt);
    for (const [tzOffset, held] of this.offsets) held.delete(localDayOf(ms, tzOffset));
    this.dropCount += 1;
    if (this.earliestAt === null || (this.earliestAt !== undefined && ms < Date.parse(this.earliestAt))) {
      this.earliestAt = undefined;
    }
  }

  /** The earliest quarter's instant: undefined when not held, null when there is no quarter. */
  earliest(): string | null | undefined {
    return this.earliestAt;
  }

  /** Holds the earliest quarter's instant unless a drop happened since `dropsAtStart`. */
  holdEarliest(at: string | null, dropsAtStart: number): void {
    if (dropsAtStart === this.dropCount) this.earliestAt = at;
  }
}

const copies = new WeakMap<DataSource, HeldDays<unknown>>();

/** The one copy of the held days of a database connection; a new connection (a test app, a restart) starts empty. */
export function heldDaysOf<Row>(dataSource: DataSource): HeldDays<Row> {
  const found = copies.get(dataSource) ?? new HeldDays<unknown>();
  copies.set(dataSource, found);
  return found as HeldDays<Row>;
}
