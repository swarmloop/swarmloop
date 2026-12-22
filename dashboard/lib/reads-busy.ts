/** Where a read in flight comes from: the API calls, the live watches not yet answered, the queries being fetched. */
type ReadSource = 'api' | 'watches' | 'queries';

/** A source's change: its level when it knows how many reads it has in flight, else one read more or less. */
type ReadChange = { level: number } | { delta: 1 | -1 };

const counts = new Map<ReadSource, number>();
let started = false;

/** Reports the reads in flight of a source: a level replaces the source's earlier one, and a count never goes below 0. */
export function reportRead(source: ReadSource, change: ReadChange): void {
  const level = 'level' in change ? change.level : (counts.get(source) ?? 0) + change.delta;
  counts.set(source, Math.max(0, level));
  mark();
}

/** The app has started: from now on the document is busy only while a read is in flight. */
export function appStarted(): void {
  started = true;
  mark();
}

/** The one write of the busy mark: on while the app has not started or any source has a read in flight. */
function mark(): void {
  if (typeof document === 'undefined') {
    return;
  }
  const busy = !started || [...counts.values()].some((count) => count > 0);
  if (busy) {
    document.documentElement.setAttribute('aria-busy', 'true');
  } else {
    document.documentElement.removeAttribute('aria-busy');
  }
}
