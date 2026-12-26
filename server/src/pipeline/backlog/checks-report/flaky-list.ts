import type { FlakyRecorded } from '../../../history/checks-figures/report-inputs';

/** One flaky test or CI job of a repository the report lists: how often it was recorded, in which runs and its newest record. */
export interface FlakyLine {
  test: string;
  count: number;
  /** The keys of the runs that recorded it, each once, oldest first. */
  runs: string[];
  /** The id of its newest record, whose failed log the tuning run reads. */
  newestId: number;
}

/** The recorded passes grouped by test, the most recorded first and then by name. `recorded` is ordered oldest first. */
export function flakyLines(recorded: FlakyRecorded[]): FlakyLine[] {
  const lines = new Map<string, FlakyLine>();
  for (const row of recorded) {
    const held = lines.get(row.test) ?? { test: row.test, count: 0, runs: [], newestId: row.id };
    lines.set(row.test, {
      test: row.test,
      count: held.count + 1,
      runs: held.runs.includes(row.runKey) ? held.runs : [...held.runs, row.runKey],
      newestId: Math.max(held.newestId, row.id),
    });
  }
  return [...lines.values()].sort((a, b) => b.count - a.count || a.test.localeCompare(b.test));
}
