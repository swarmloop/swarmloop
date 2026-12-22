/** The lines of a failing job's log that the planner reads, the last ones. */
export const LOG_LINES = 60;

/** The text, or its last `keep` lines after a note that says how many lines are left out and where the whole text is. */
export function tail(text: string, keep: number, whole: string): string {
  const lines = text.trimEnd().split('\n');
  if (lines.length <= keep) return lines.join('\n');
  return [`${lines.length - keep} earlier lines are left out; the whole text is ${whole}.`, ...lines.slice(-keep)].join(
    '\n',
  );
}
