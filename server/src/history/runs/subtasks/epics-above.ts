import type { RunEntity } from '../run.entity';
import type { RunRepository } from '../run.repository';

/** The epics above the run, the nearest first. The walk stops at a missing parent, and at a parent it has already met, so a chain that loops back ends. */
export async function epicsAbove(
  runs: Pick<RunRepository, 'findById'>,
  run: { id?: number; parentRunId?: number | null },
): Promise<RunEntity[]> {
  const found: RunEntity[] = [];
  const met = new Set<number>(typeof run.id === 'number' ? [run.id] : []);
  for (let at = run; typeof at.parentRunId === 'number' && !met.has(at.parentRunId);) {
    met.add(at.parentRunId);
    const parent = await runs.findById(at.parentRunId);
    if (!parent) break;
    found.push(parent);
    at = parent;
  }
  return found;
}
