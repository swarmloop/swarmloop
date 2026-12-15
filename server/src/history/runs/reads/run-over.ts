import { waitsOnMerge } from '../../../contract/states/waits';
import { isEpic } from '../../../contract/steps/subtask';
import type { RunRow } from './listed-runs';
import { storedState } from '../../run-state';

/** True when a run is over and gains no more rows; a run that is not over can still run or be resumed. */
export function runOver(run: RunRow): boolean {
  const { state, reason } = storedState(run);
  if (state === 'stopped') return true;
  const epic = isEpic(run);
  // A plain run or a part that is ready to merge has ended too; an epic's parent still gets answers and a merge look until it merges or closes.
  return state === 'done' || (!epic && (state === 'failed' || waitsOnMerge(state, reason)));
}
