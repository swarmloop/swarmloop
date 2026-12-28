/** A task's time: the time its agents worked, its run's active time. The one definition of a task's time. */
export function taskMs<Id>(id: Id, workMsOf: (id: Id) => number): number {
  return workMsOf(id);
}

/**
 * An epic's time: from the start of its run to its done time. Null when the run has no done time or the span is not a
 * number of 0 or more. The one definition of an epic's time.
 */
export function epicMs(run: { createdAt: string; doneAt: string | null }): number | null {
  const ms = Date.parse(run.doneAt ?? '') - Date.parse(run.createdAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}
