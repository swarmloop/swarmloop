import type { LiveChange } from '../../../live/change';

/** A part of a run list row that is read apart from the run's own row. */
export type RowPart =
  'row' | 'state' | 'waits' | 'duration' | 'figures' | 'plan' | 'requirements' | 'relaunch' | 'label';

/** Every part: what a run the list does not keep yet is read with. */
export const ALL_PARTS: readonly RowPart[] = [
  'row',
  'state',
  'waits',
  'duration',
  'figures',
  'plan',
  'requirements',
  'relaunch',
  'label',
];

/** The run columns each part is worked out from. */
const COLUMN_PARTS: ReadonlyArray<[RowPart, readonly string[]]> = [
  ['state', ['status', 'currentStep', 'state', 'stateReason', 'mergeOutcome']],
  ['waits', ['status', 'state', 'stateReason']],
  ['relaunch', ['status', 'currentStep']],
  ['duration', ['status', 'doneAt', 'endedAt', 'activeMs', 'finalFigures']],
  ['figures', ['status', 'doneAt', 'endedAt', 'spentUsd', 'finalFigures']],
  ['requirements', ['title']],
  ['label', ['backlogId', 'taskId']],
];

/** The parts a change of the pipeline's claim on a run feeds: its own state, and the waits that go with it. */
export const CLAIM_PARTS: readonly RowPart[] = ['state', 'waits'];

/** The columns of a child that feed a part of its parent's row: a new place under a parent changes the parent's plan. */
const PARENT_PARTS: ReadonlyArray<[RowPart, readonly string[]]> = [['plan', ['parentRunId']]];

/** The columns of a child that its parent's row shows: task counts, the look flag and the epic figures. */
const PARENT_COLUMNS: readonly string[] = [
  'status',
  'currentStep',
  'state',
  'stateReason',
  'mergeOutcome',
  'spentUsd',
  'doneAt',
  'endedAt',
  'parentRunId',
  'taskId',
];

/** The parts of a row a change feeds; none when the change touches nothing the row shows. */
export function partsOf(change: LiveChange): RowPart[] {
  switch (change.kind) {
    case 'run':
      return [
        'row',
        ...COLUMN_PARTS.filter(([, columns]) => columns.some((column) => change.columns.includes(column))).map(
          ([part]) => part,
        ),
      ];
    case 'document':
      if (change.document === 'subtasks') return ['plan'];
      return change.document === 'requirements' ? ['requirements'] : [];
    case 'visit':
      return ['duration', 'relaunch'];
    case 'label':
      return ['label'];
    case 'agent':
      return ['figures'];
    case 'removed':
      return ['row'];
    case 'loop':
    case 'review-round':
    case 'check':
      return [];
  }
}

/** Whether the change of a subtask run moves what its parent's row shows. */
export function touchesParent(change: LiveChange): boolean {
  switch (change.kind) {
    case 'run':
      return PARENT_COLUMNS.some((column) => change.columns.includes(column));
    case 'removed':
    case 'agent':
      return true;
    case 'document':
    case 'visit':
    case 'loop':
    case 'review-round':
    case 'check':
    case 'label':
      return false;
  }
}

/** The parts of its parent's row that a change of a run feeds; a creation lists every column, so it feeds them too. */
export function parentPartsOf(change: LiveChange): RowPart[] {
  if (change.kind !== 'run') return [];
  return PARENT_PARTS.filter(([, columns]) => columns.some((column) => change.columns.includes(column))).map(
    ([part]) => part,
  );
}
