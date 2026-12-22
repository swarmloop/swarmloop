/** A run that ends the same way a third time on the same tree is not resumed or replayed again. */
export const REPEAT_LIMIT = 3;

/** The fields that say how a run ended: two ends with the same four are one way of ending. */
const END_FIELDS = ['endRun', 'endStep', 'endCode', 'endHeads'] as const;

/** The ends of `ends` that end the same way as `latest`: the same run, step, reason code and heads. */
export function sameWayEnds(
  ends: readonly Record<string, string>[],
  latest: Record<string, string>,
): Record<string, string>[] {
  return ends.filter((end) => END_FIELDS.every((name) => end[name] === latest[name]));
}

/** What a run that ended the same way a third time reads: the run, its step and its reason code. */
export function repeatedEnd(run: string, latest: Record<string, string>): string {
  return `${run} ended the same way a third time on the same tree (${latest.endStep}, ${latest.endCode || 'no reason code'})`;
}
