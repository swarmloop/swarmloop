import type { RunReads } from './reads/run-reads';

interface Startable {
  startedBy: string | null;
  parentRunId: number | null;
}

/**
 * The login whose credentials each run uses: its own starter, or for a subtask the starter of its parent, in the order
 * of the list. Null for an old run with no starter. The parents of the whole list are read in one statement.
 */
export async function startersOf(
  runs: Pick<RunReads, 'startedByOf'>,
  list: readonly Startable[],
): Promise<(string | null)[]> {
  const parents = [...new Set(list.flatMap((run) => (run.parentRunId === null ? [] : [run.parentRunId])))];
  const startedBy = await runs.startedByOf(parents);
  return list.map((run) => (run.parentRunId === null ? run.startedBy : (startedBy.get(run.parentRunId) ?? null)));
}

/** The login whose credentials a run uses: see `startersOf`. */
export async function starterOf(runs: Pick<RunReads, 'startedByOf'>, run: Startable): Promise<string | null> {
  return (await startersOf(runs, [run]))[0] ?? null;
}
