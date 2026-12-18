import type { LiveChange } from '../../live/change';

/**
 * The columns of a run row that the Overview's figures and facts read: the stats read of a run (its status, state,
 * outcome, times, figures, task columns and the prompt its title comes from).
 */
const SHOWN_COLUMNS: ReadonlySet<string> = new Set([
  'title',
  'prompt',
  'parentRunId',
  'status',
  'runtime',
  'state',
  'stateReason',
  'mergeOutcome',
  'doneAt',
  'startedBy',
  'milestoneId',
  'spentUsd',
  'activeMs',
  'returns',
  'backlogId',
  'taskId',
  'taskNote',
  'position',
  'taskStatus',
  'currentStep',
  'dependsRefs',
]);

/** The columns of a run row that move what the backlog facts read: when a task merged, and a run's stored estimate, which the milestone time is worked out from. */
const MERGE_COLUMNS: ReadonlySet<string> = new Set(['mergeOutcome', 'state', 'status', 'taskStatus', 'eta']);

/** A step row or a loop row of the stats read: a visit and a loop change. A run that is gone leaves the figures too. */
const ROW_KINDS: ReadonlySet<LiveChange['kind']> = new Set(['visit', 'loop', 'removed']);

function touchesFigures(change: LiveChange): boolean {
  if (change.kind === 'run') {
    return change.columns.some((column) => SHOWN_COLUMNS.has(column));
  }
  return ROW_KINDS.has(change.kind);
}

/** The distinct keys of the runs whose change moves what the Overview's figures show. */
export function figureKeysOf(changes: LiveChange[]): string[] {
  return [...new Set(changes.filter(touchesFigures).map((change) => change.key))];
}

/** True when a run change moves a merge, a task's status or a run's estimate, or a run is gone: the backlog facts read it. */
export function mergeChanged(changes: LiveChange[]): boolean {
  return changes.some(
    (change) =>
      change.kind === 'removed' ||
      (change.kind === 'run' && change.columns.some((column) => MERGE_COLUMNS.has(column))),
  );
}
