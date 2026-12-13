const DAY_MS = 86_400_000;

/** The one rule for whether a stored price, model list or remote list is refreshed: never tried, or tried a day ago or more. A failed try stores its time too, so it waits a day. */
export function refreshDue(triedAt: string | null, now: number): boolean {
  if (triedAt === null) return true;
  const tried = Date.parse(triedAt);
  return Number.isNaN(tried) || now - tried >= DAY_MS;
}
