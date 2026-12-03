import type { RunRepository } from './run.repository';

/** The login whose credentials a run uses: its own starter, or for a subtask the starter of its parent. Null for an old run with no starter. */
export async function starterOf(
  runs: Pick<RunRepository, 'findById'>,
  run: { startedBy: string | null; parentRunId: number | null },
): Promise<string | null> {
  if (run.parentRunId === null) {
    return run.startedBy;
  }
  const parent = await runs.findById(run.parentRunId);
  return parent?.startedBy ?? null;
}
