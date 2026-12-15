import type { RunEntity } from '../run.entity';
import type { RunRepository } from '../run.repository';

/** The epics above the run, the nearest first. */
export async function epicsAbove(
  runs: Pick<RunRepository, 'findById'>,
  run: { parentRunId?: number | null },
): Promise<RunEntity[]> {
  const found: RunEntity[] = [];
  for (let at = run; typeof at.parentRunId === 'number';) {
    const parent = await runs.findById(at.parentRunId);
    if (!parent) break;
    found.push(parent);
    at = parent;
  }
  return found;
}
