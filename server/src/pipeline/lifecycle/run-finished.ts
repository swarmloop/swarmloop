import { blockedOnPerson, waitsOnMerge } from '../../contract/states/waits';
import type { RunEntity } from '../../history/entities';
import { storedState } from '../../history/run-state';

/** When and how a run finished: `settled` is a run whose end is final (merged, closed, skipped), so it is freed at once. */
interface RunFinish {
  at: number;
  settled: boolean;
}

/**
 * The one rule of finished: a run is finished when it is merged, closed, done or skipped, or when it ended without a
 * merge as a subtask whose epic is finished. Null for a run that works and for an ended run a person may still resume.
 */
export function runFinish(run: RunEntity, byId: ReadonlyMap<number, RunEntity>): RunFinish | null {
  const { state, reason, outcome } = storedState(run);
  if (outcome !== null) {
    return { at: finishedAt(run), settled: true };
  }
  if (waitsOnMerge(state, reason)) {
    return { at: finishedAt(run), settled: false };
  }
  const parent =
    (state === 'stopped' || state === 'failed' || blockedOnPerson(state, reason)) && run.parentRunId !== null
      ? byId.get(run.parentRunId)
      : null;
  const epic = parent ? runFinish(parent, byId) : null;
  return epic && { at: Math.max(finishedAt(run), epic.at), settled: false };
}

/** When a run finished. The merge watch's own writes move `updatedAt`, so a done run it has seen keeps its `doneAt`. */
function finishedAt(run: RunEntity): number {
  return Date.parse(run.doneAt ?? run.updatedAt);
}
