import type { RunSummary } from '../../../contract/views/run-summary';
import type { LiveChange } from '../../../live/change';
import type { PeriodFigures, PeriodWindow } from '../../../history/stats/page/period-figures';
import { HeldRange } from '../../overview/held-range';

/** Which period a read is for: the one shown, or the one before it. */
export type PeriodSlot = 'current' | 'previous';

/** Reads the figures of a window for its slot, from the held copy when the copy is kept, else by `read`. */
export type PeriodRead = (
  slot: PeriodSlot,
  window: PeriodWindow,
  read: () => Promise<PeriodFigures>,
) => Promise<PeriodFigures>;

/** The run columns that move a period's figures: a run's start, its end, its state, its merge, its parent, its milestone or its backlog. */
const MOVING_COLUMNS: readonly string[] = [
  'createdAt',
  'endedAt',
  'state',
  'status',
  'taskStatus',
  'doneAt',
  'mergeOutcome',
  'parentRunId',
  'milestoneId',
  'backlogId',
];

/** The column a run writes when it takes spend: its spend moves a period only once the run is done. */
const SPEND_COLUMN = 'spentUsd';

type MovesKey = (key: string) => boolean;

/** The held key of a window: its bounds, its viewer's offset and its unit. */
function keyOf(window: PeriodWindow): string {
  return `${window.fromUtc}|${window.toUtc}|${window.tzOffset}|${window.unit}`;
}

/** Whether a window holds the instant, `[fromUtc, toUtc)`. */
function holdsInstant(window: PeriodWindow, instant: string): boolean {
  const at = Date.parse(instant);
  return at >= Date.parse(window.fromUtc) && at < Date.parse(window.toUtc);
}

/** Whether a change writes spend or a visit: the spend of a run moves a period only when the run is done. */
function spendsOf(change: LiveChange): boolean {
  return change.kind === 'visit' || (change.kind === 'run' && change.columns.includes(SPEND_COLUMN));
}

/** Whether a change moves the figures of the periods: a return, a moving run write, or a spend of a done run. */
function movesPeriod(change: LiveChange, rows: Map<string, RunSummary>): boolean {
  if (change.kind === 'loop') return true;
  if (change.kind === 'run' && change.columns.some((column) => MOVING_COLUMNS.includes(column))) return true;
  return spendsOf(change) && rows.get(change.key)?.status === 'done';
}

/**
 * Which held keys a batch moves, or null when it moves none. A removed run moves every key. A moving change moves the keys
 * whose window holds its run's start or its epic's, read from the run list; one with no row in the list moves every key.
 * A key with no window is moved too, since its read is not known to be current.
 */
function movesKeyOf(
  changes: LiveChange[],
  rows: RunSummary[],
  windows: ReadonlyMap<string, PeriodWindow>,
): MovesKey | null {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const instants: string[] = [];
  for (const change of changes) {
    if (change.kind === 'removed') return () => true;
    if (!movesPeriod(change, byKey)) continue;
    const row = byKey.get(change.key);
    if (!row) return () => true;
    instants.push(row.createdAt);
    const parent = row.parentKey ? byKey.get(row.parentKey) : undefined;
    if (parent) instants.push(parent.createdAt);
  }
  if (instants.length === 0) return null;
  return (key) => {
    const window = windows.get(key);
    return window === undefined || instants.some((instant) => holdsInstant(window, instant));
  };
}

/**
 * The held figures of the Stats page's two periods: the one shown and the one before. A period's figures are held by
 * window; a live batch drops only the windows its runs' starts (or their epic's) fall in, so a run started today never
 * moves the period before. Spend and estimates of a run that is not done move nothing.
 */
export class HeldPeriods {
  private readonly current = new HeldRange<PeriodFigures>(() => true);
  private readonly previous = new HeldRange<PeriodFigures>(() => true);
  /** The window of each key offered, for the keys of this pass and of the reads held from earlier passes. */
  private readonly windows = new Map<string, PeriodWindow>();
  /** The keys offered in the pass under way. */
  private readonly asked = new Set<string>();

  /** The figures of the window for its slot: held, else read by `read` and kept. */
  readonly offer: PeriodRead = (slot, window, read) => {
    const key = keyOf(window);
    this.windows.set(key, window);
    this.asked.add(key);
    return this[slot].of(key, read);
  };

  /** Lays a batch of changes over the held figures; `rows` are the run list's rows, which name each changed run's window. */
  observe(changes: LiveChange[], rows: RunSummary[]): void {
    const movesKey = movesKeyOf(changes, rows, this.windows);
    if (movesKey === null) return;
    this.current.observe([], [], movesKey);
    this.previous.observe([], [], movesKey);
  }

  /** Drops every held figure, as when no watch is left. */
  clear(): void {
    this.current.clear();
    this.previous.clear();
    this.windows.clear();
    this.asked.clear();
  }

  /** A pass of answers ended: the figures it did not ask for are dropped, with their windows. */
  endPass(): void {
    for (const key of this.windows.keys()) {
      if (!this.asked.has(key)) this.windows.delete(key);
    }
    this.asked.clear();
    this.current.endPass();
    this.previous.endPass();
  }
}
