import type { RunEntity } from '../history/entities';
import type { RunRepository } from '../history/runs/run.repository';

const READS = ['listRuns', 'listByKeys', 'listDoneEpicsWithOpenSubtasks', 'childLines'] as const;

/**
 * Watches the run reads of `runs` from now on, without changing what they return. The returned function gives the
 * distinct keys of every row those reads returned. A spec that calls it restores the spies with `jest.restoreAllMocks`.
 */
export function watchRunReads(runs: RunRepository): () => Promise<string[]> {
  const reads: Promise<RunEntity[]>[] = [];
  for (const name of READS) {
    const original = runs[name].bind(runs) as (...args: unknown[]) => Promise<RunEntity[]>;
    jest.spyOn(runs, name).mockImplementation((...args: unknown[]) => {
      const read = original(...args);
      reads.push(read);
      return read;
    });
  }
  return async () => [...new Set((await Promise.all(reads)).flat().map((run) => run.key))];
}
