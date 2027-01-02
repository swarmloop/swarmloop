import type { DeliveryEntry } from '../../../../contract/documents/delivery';
import { waitsOnMerge } from '../../../../contract/states/waits';
import type { BacklogRepository, BacklogTaskRecord } from '../../../../history/backlog/backlog.repository';
import { MERGE_REQUEST } from '../../../../history/documents/merge-request-blocks';
import { storedState, type StoredRow } from '../../../../history/run-state';
import { deliveryOf, parsedDelivery, toPublish } from '../../../../steps/contract/delivery-list';
import { ARTIFACTS } from '../../../../steps/contract/artifacts';
import { CLOSED_NOTE } from '../../../../steps/shared/publishing/merge-rules';
import type { PassRun } from '../../scheduling/tick/pass-runs';
import type { PassState } from '../../scheduling/tick/pass-state';

export type Backlog = Awaited<ReturnType<BacklogRepository['listBacklogs']>>[number];

export const NO_REQUEST_NOTE = 'its run is done without a merge request; needs a person';

/** Whether the patch changes a field of the task. */
export function changes(task: BacklogTaskRecord, patch: Partial<BacklogTaskRecord>): boolean {
  return Object.entries(patch).some(
    ([field, value]) => JSON.stringify(task[field as keyof BacklogTaskRecord]) !== JSON.stringify(value),
  );
}

/** What a task's run asks of the merge pass: adopt what MergeWatch saw merged, note a closed request, clear a stale note, or merge. */
type Branch = 'adopt' | 'close' | 'clear' | 'merge';

/** The one decision of the pass for a task's run, from the run as it is read. */
export function branchOf(run: StoredRow): Branch {
  const { state, reason, outcome } = storedState(run);
  if (outcome === 'merged') return 'adopt';
  if (outcome === 'closed') return 'close';
  return waitsOnMerge(state, reason) ? 'merge' : 'clear';
}

/**
 * Whether the branch changes the task: an adoption and a merge ask, the two notes only when the note is out of date. A
 * run that waits on its merge with no merge request only has its note said, so it asks only when the note is out of date.
 */
export function asksChange(task: BacklogTaskRecord, run: PassRun, state: PassState): boolean {
  const branch = branchOf(run);
  if (branch === 'close') return changes(task, { note: CLOSED_NOTE });
  if (branch === 'merge' && !state.bodyOf(run.key, MERGE_REQUEST)) {
    return changes(task, { note: NO_REQUEST_NOTE });
  }
  return branch !== 'clear' || changes(task, { note: '' });
}

/** The repositories the run publishes, as its delivery list says; a read one is never looked up, noted or merged. */
export function publishedBy(
  task: BacklogTaskRecord,
  run: StoredRow & { key: string },
  state: PassState,
): DeliveryEntry[] {
  return toPublish(deliveryOf(parsedDelivery(state.bodyOf(run.key, ARTIFACTS.delivery.kind)), task.repositories));
}

/** The repositories the run publishes that the task has not merged into yet, and that are not read only now. */
export function unmerged(
  task: BacklogTaskRecord,
  run: StoredRow & { key: string },
  state: PassState,
  readOnly: string[],
): string[] {
  return publishedBy(task, run, state)
    .map((entry) => entry.repo)
    .filter((repo) => !readOnly.includes(repo) && !(repo in task.merged));
}
