import type { RunSummary } from '@contract/api';
import { stateWord } from '@contract/states/state-words';
import type { StateWord } from '@contract/states/state-words';
import { when } from '../../../lib/format/format';

/** The state word of a run, the same one the list and the run page show. */
export function runWord(
  run: Pick<RunSummary, 'state' | 'stateReason' | 'parentKey' | 'merge' | 'mergeWait'>,
): StateWord {
  return stateWord(
    run.state,
    run.stateReason,
    { subtask: Boolean(run.parentKey), merge: run.merge, mergeWait: run.mergeWait },
    when,
  );
}
